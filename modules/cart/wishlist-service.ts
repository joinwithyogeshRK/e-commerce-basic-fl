import { and, eq, isNull, sql } from 'drizzle-orm';
import { getDb, type Executor, type Tx } from '@/core/db/client';
import { withTransaction } from '@/core/db/transaction';
import { AppError } from '@/core/errors/app-error';
import { log } from '@/core/observability/context';
import { productVariants, products } from '@/modules/catalog/schema';
import { wishlistItems, wishlists } from './schema';
import { applyAddToCart, loadAddableVariant } from './cart-service';
import { withTransactionalIdempotency } from '@/core/http/idempotency';
import {
  WISHLIST_MOVE_SCOPE,
  deriveOperationKey,
  idempotencyUserId,
} from './idempotency';
import { GUEST_CART_TTL_DAYS, type Owner } from './identity';

/**
 * Saved items.
 *
 * Product-level, not variant-level: a shopper saving a dress has not yet
 * decided on a size, and forcing that decision at save time would put the
 * same dress in the list three times.
 *
 * Visibility matches the storefront — a product that cannot be viewed cannot
 * be newly saved. A product that becomes unpublished AFTER being saved keeps
 * its row and is surfaced as unavailable, because deleting it would quietly
 * erase something the customer chose to keep.
 *
 * Nothing here touches inventory.
 */

function ownerPredicate(owner: Owner) {
  return owner.kind === 'user'
    ? eq(wishlists.userId, owner.userId)
    : eq(wishlists.anonymousTokenHash, owner.tokenHash);
}

export async function findWishlist(
  owner: Owner,
  exec: Executor = getDb()
): Promise<string | null> {
  const db = exec as ReturnType<typeof getDb>;
  const [row] = await db
    .select({ id: wishlists.id })
    .from(wishlists)
    .where(ownerPredicate(owner))
    .limit(1);
  return row?.id ?? null;
}

/** Creates on demand, relying on the partial unique indexes against races. */
export async function ensureWishlist(owner: Owner, tx: Tx): Promise<string> {
  const existing = await findWishlist(owner, tx);
  if (existing) return existing;

  await tx
    .insert(wishlists)
    .values(
      owner.kind === 'user'
        ? { userId: owner.userId }
        : {
            anonymousTokenHash: owner.tokenHash,
            // Mirrors the cart and the cookie: 60 days from creation.
            expiresAt: new Date(Date.now() + GUEST_CART_TTL_DAYS * 86_400_000),
          }
    )
    .onConflictDoNothing();

  const created = await findWishlist(owner, tx);
  if (!created) throw AppError.internal('Wishlist could not be created.');
  return created;
}

/** Live, viewable products only — the same rule the storefront applies. */
async function requireLiveProduct(productId: string, tx: Tx) {
  const [row] = await tx
    .select({ id: products.id, title: products.title })
    .from(products)
    .where(
      and(eq(products.id, productId), eq(products.status, 'active'), isNull(products.deletedAt))
    )
    .limit(1);

  if (!row) throw AppError.validation('That product is not available to save.');
  return row;
}

/**
 * Saves a product. Saving the same product twice is a no-op, not an error —
 * tapping a heart that is already filled should not produce a failure.
 */
export async function addToWishlist(
  owner: Owner,
  productId: string
): Promise<{ wishlistId: string; productId: string; added: boolean }> {
  return withTransaction(
    async (tx) => {
      const product = await requireLiveProduct(productId, tx);
      const wishlistId = await ensureWishlist(owner, tx);

      const inserted = await tx
        .insert(wishlistItems)
        .values({ wishlistId, productId })
        .onConflictDoNothing({ target: [wishlistItems.wishlistId, wishlistItems.productId] })
        .returning({ id: wishlistItems.id });

      log().info('wishlist.item_added', { productId: product.id, added: inserted.length > 0 });
      return { wishlistId, productId, added: inserted.length > 0 };
    },
    { name: 'wishlist.add' }
  );
}

export async function removeFromWishlist(
  owner: Owner,
  productId: string
): Promise<{ removed: boolean }> {
  return withTransaction(
    async (tx) => {
      const wishlistId = await findWishlist(owner, tx);
      if (!wishlistId) return { removed: false };

      const deleted = await tx
        .delete(wishlistItems)
        .where(
          and(eq(wishlistItems.wishlistId, wishlistId), eq(wishlistItems.productId, productId))
        )
        .returning({ id: wishlistItems.id });

      return { removed: deleted.length > 0 };
    },
    { name: 'wishlist.remove' }
  );
}

/**
 * Moves a saved product into the cart.
 *
 * ── Why this is one transaction ────────────────────────────────────────────
 * It was three: validate, add to cart, remove from the wishlist. If the add
 * committed and the removal failed, the shopper ended up with the item in
 * both places — and a retry would add it a second time. All three now share a
 * transaction, so the move either happens completely or not at all.
 *
 * ── The rule that still holds ──────────────────────────────────────────────
 * The saved item is removed ONLY after the cart operation succeeds. Validation
 * failures — unknown variant, wrong product, withdrawn product, insufficient
 * stock — all throw before the delete, and the rollback means nothing was
 * removed even if a later statement fails.
 *
 * ── Idempotency ────────────────────────────────────────────────────────────
 * With an `operationKey`, a retry replays the first outcome. Without one the
 * move applies unconditionally, which is the pre-existing behaviour.
 */
export async function moveWishlistItemToCart(
  owner: Owner,
  input: { productId: string; variantId?: string | null; quantity: number },
  operationKey?: string
): Promise<{
  variantId: string;
  quantity: number;
  removedFromWishlist: boolean;
  replayed: boolean;
}> {
  return withTransaction(
    async (tx) => {
      const apply = async () => {
        const variantId = await resolveVariantForMove(input, tx);

        // Full cart validation first. Throws — and so rolls back — before
        // anything is removed from the wishlist.
        await loadAddableVariant(variantId, tx);
        const added = await applyAddToCart(owner, { variantId, quantity: input.quantity }, tx);

        const wishlistId = await findWishlist(owner, tx);
        let removed = false;
        if (wishlistId) {
          const deleted = await tx
            .delete(wishlistItems)
            .where(
              and(
                eq(wishlistItems.wishlistId, wishlistId),
                eq(wishlistItems.productId, input.productId)
              )
            )
            .returning({ id: wishlistItems.id });
          removed = deleted.length > 0;
        }

        return { variantId, quantity: added.quantity, removedFromWishlist: removed };
      };

      if (!operationKey) {
        const result = await apply();
        return { ...result, replayed: false };
      }

      const outcome = await withTransactionalIdempotency(
        {
          scope: WISHLIST_MOVE_SCOPE,
          key: deriveOperationKey(owner, operationKey),
          userId: idempotencyUserId(owner),
          payload: {
            productId: input.productId,
            variantId: input.variantId ?? null,
            quantity: input.quantity,
          },
        },
        tx,
        apply
      );

      return { ...outcome.value, replayed: outcome.status === 'replayed' };
    },
    { name: 'wishlist.moveToCart' }
  );
}

/**
 * Decides which variant the move targets.
 *
 * A single option-less variant — the implicit default — is chosen
 * automatically. Anything else must be named by the caller, because the
 * server will not pick a size on a customer's behalf. A named variant must
 * belong to the product named, or a wishlist route would become a way to add
 * an arbitrary variant.
 */
async function resolveVariantForMove(
  input: { productId: string; variantId?: string | null },
  tx: Tx
): Promise<string> {
  if (input.variantId) {
    const [owned] = await tx
      .select({ id: productVariants.id })
      .from(productVariants)
      .where(
        and(
          eq(productVariants.id, input.variantId),
          eq(productVariants.productId, input.productId)
        )
      )
      .limit(1);
    if (!owned) throw AppError.validation('That option does not belong to this product.');
    return input.variantId;
  }

  const candidates = await tx
    .select({ id: productVariants.id, options: productVariants.options })
    .from(productVariants)
    .where(
      and(
        eq(productVariants.productId, input.productId),
        eq(productVariants.isActive, true),
        isNull(productVariants.deletedAt)
      )
    );

  const selectable = candidates.filter((c) => {
    const options = (c.options ?? {}) as Record<string, string>;
    return Object.keys(options).filter((k) => k !== 'colorHex' && k !== 'colourHex').length > 0;
  });

  if (candidates.length === 1 && selectable.length === 0) return candidates[0].id;

  throw AppError.validation('Choose the options you want before adding this to your bag.', {
    requiresVariantSelection: true,
    productId: input.productId,
  });
}

/**
 * Folds a guest wishlist into the customer's.
 *
 * Union, not sum — a saved product is saved or it is not. Idempotent: the
 * guest wishlist is deleted in the same transaction, so repeating the call
 * finds nothing. Located by token hash only; the destination is always the
 * authenticated user.
 */
export async function mergeGuestWishlist(
  userId: string,
  guestTokenHash: string
): Promise<{ merged: number }> {
  return withTransaction(
    async (tx) => {
      const [guest] = await tx
        .select({ id: wishlists.id })
        .from(wishlists)
        .where(eq(wishlists.anonymousTokenHash, guestTokenHash))
        .limit(1);

      if (!guest) return { merged: 0 };

      const userWishlistId = await ensureWishlist({ kind: 'user', userId }, tx);
      if (guest.id === userWishlistId) return { merged: 0 };

      const moved = await tx.execute(sql`
        INSERT INTO ${wishlistItems} (id, wishlist_id, product_id, created_at)
        SELECT gen_random_uuid(), ${userWishlistId}, w.product_id, w.created_at
        FROM ${wishlistItems} w
        WHERE w.wishlist_id = ${guest.id}
        ON CONFLICT (wishlist_id, product_id) DO NOTHING
      `);

      await tx.delete(wishlistItems).where(eq(wishlistItems.wishlistId, guest.id));
      await tx.delete(wishlists).where(eq(wishlists.id, guest.id));

      const merged =
        typeof (moved as { rowCount?: number }).rowCount === 'number'
          ? ((moved as { rowCount?: number }).rowCount ?? 0)
          : 0;

      log().info('wishlist.guest_merged', { userId, merged });
      return { merged };
    },
    { name: 'wishlist.mergeGuest' }
  );
}
