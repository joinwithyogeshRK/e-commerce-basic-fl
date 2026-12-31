import { and, eq, sql } from 'drizzle-orm';
import { getDb, type Executor, type Tx } from '@/core/db/client';
import { withTransaction } from '@/core/db/transaction';
import { AppError } from '@/core/errors/app-error';
import { mixedCurrencyMessage, resolveSingleCurrency, type Minor } from '@/core/money';
import { log } from '@/core/observability/context';
import { productVariants, products } from '@/modules/catalog/schema';
import { inventory } from '@/modules/inventory/schema';
import { availableSql } from '@/modules/inventory/availability';
import { withTransactionalIdempotency } from '@/core/http/idempotency';
import { cartItems, carts } from './schema';
import type { Owner } from './identity';
import { describeOwner, GUEST_CART_TTL_DAYS } from './identity';
import { CART_ADD_SCOPE, deriveOperationKey, idempotencyUserId } from './idempotency';

/**
 * Shopping cart.
 *
 * ── What a cart is NOT ─────────────────────────────────────────────────────
 * A cart does not hold stock. Nothing in this file writes `on_hand` or
 * `reserved`, and no `inventory_movements` row is ever created. Reservations
 * are taken at checkout by `reservation-service.ts`, which this module does
 * not call and does not modify. Putting something in a basket is not a claim
 * on it, and telling a customer otherwise is a promise the warehouse has not
 * made.
 *
 * ── Availability ───────────────────────────────────────────────────────────
 * Read through `availableSql` from the inventory module, so the number that
 * limits a cart line is the same number `reserveStock` will enforce. A
 * variant with NO inventory row is untracked: stock unknown, and therefore
 * not addable. Unknown is not zero, but it is also not "yes".
 *
 * ── Prices ─────────────────────────────────────────────────────────────────
 * `unit_price_snapshot` records what the customer was shown WHEN THEY ADDED
 * the item, written by the server from the database. It is never read back as
 * the price to charge — the hydrated cart always reports the live variant
 * price, and the snapshot exists only to say "this changed since you added
 * it". No client-supplied price reaches the database.
 */

export type CartOwnerResolution = { cartId: string; created: boolean };

const MAX_LINE_QUANTITY = 999;

/* ------------------------------------------------------------------ *
 *  Cart resolution
 * ------------------------------------------------------------------ */

function ownerPredicate(owner: Owner) {
  return owner.kind === 'user'
    ? and(eq(carts.userId, owner.userId), eq(carts.status, 'active'))
    : and(eq(carts.anonymousTokenHash, owner.tokenHash), eq(carts.status, 'active'));
}

/** The owner's active cart, or null. Never creates one. */
export async function findCart(owner: Owner, exec: Executor = getDb()): Promise<string | null> {
  const db = exec as ReturnType<typeof getDb>;
  const [row] = await db.select({ id: carts.id }).from(carts).where(ownerPredicate(owner)).limit(1);
  return row?.id ?? null;
}

/**
 * The owner's active cart, creating one if needed.
 *
 * `ON CONFLICT DO NOTHING` against the partial unique indexes, then re-read:
 * two tabs adding simultaneously must not produce two carts, and the index is
 * the only thing that can guarantee that.
 */
export async function ensureCart(owner: Owner, tx: Tx): Promise<string> {
  const existing = await findCart(owner, tx);
  if (existing) return existing;

  // `returning` so the common case — this owner's first cart — costs one
  // round trip instead of two. The re-read below still runs when the insert
  // hits the index, which is the only case that needs it.
  const [inserted] = await tx
    .insert(carts)
    .values(
      owner.kind === 'user'
        ? { userId: owner.userId, status: 'active' as const }
        : {
            anonymousTokenHash: owner.tokenHash,
            status: 'active' as const,
            // Mirrors the cookie exactly. A signed-in cart has no expiry: it
            // belongs to an account and is that account's to keep.
            expiresAt: new Date(Date.now() + GUEST_CART_TTL_DAYS * 86_400_000),
          }
    )
    .onConflictDoNothing()
    .returning({ id: carts.id });

  if (inserted) return inserted.id;

  // The conflict path: another tab created it between the read and the
  // insert, so the index did its job and the row to use is theirs.
  const created = await findCart(owner, tx);
  if (!created) throw AppError.internal('Cart could not be created.');
  return created;
}

/* ------------------------------------------------------------------ *
 *  Addability
 * ------------------------------------------------------------------ */

export type AddableVariant = {
  variantId: string;
  sku: string;
  /** Branded minor units, straight from the database. */
  price: Minor;
  currency: string;
  available: number;
  productTitle: string;
};

/**
 * Checks that a variant may be newly added, and reports how many are sellable.
 *
 * Applies the same visibility rule as the storefront — an unpublished or
 * deleted product is not addable, exactly as it is not viewable — plus the
 * variant's own active flag, plus tracked availability.
 *
 * Deliberately a single query: checking visibility and availability in two
 * round trips leaves a window where one is true and the other is not.
 */
export async function loadAddableVariant(
  variantId: string,
  exec: Executor
): Promise<AddableVariant> {
  const db = exec as ReturnType<typeof getDb>;

  const [row] = await db
    .select({
      variantId: productVariants.id,
      sku: productVariants.sku,
      price: productVariants.price,
      currency: productVariants.currency,
      isActive: productVariants.isActive,
      variantDeletedAt: productVariants.deletedAt,
      productTitle: products.title,
      productStatus: products.status,
      productDeletedAt: products.deletedAt,
      // Null when no inventory row exists: untracked, not zero.
      available: sql<number | null>`(
        SELECT ${availableSql} FROM ${inventory}
        WHERE ${inventory.variantId} = ${productVariants}.id
        LIMIT 1
      )`,
    })
    .from(productVariants)
    .innerJoin(products, eq(products.id, productVariants.productId))
    .where(eq(productVariants.id, variantId))
    .limit(1);

  if (!row) throw AppError.notFound('variant');

  if (row.variantDeletedAt || !row.isActive) {
    throw AppError.validation('That option is no longer available.');
  }
  if (row.productDeletedAt || row.productStatus !== 'active') {
    throw AppError.validation('That product is no longer available.');
  }
  if (row.available === null) {
    // Untracked. Refusing is the honest answer: we do not know that we have it.
    throw AppError.validation('That item is not currently available to order.');
  }

  return {
    variantId: row.variantId,
    sku: row.sku,
    price: row.price,
    currency: row.currency,
    available: Number(row.available),
    productTitle: row.productTitle,
  };
}

function assertWithinAvailability(requested: number, available: number, sku: string): void {
  if (requested > available) {
    throw AppError.insufficientStock({
      sku,
      requested,
      available,
      message:
        available === 0
          ? 'That item is out of stock.'
          : `Only ${available} available. Reduce the quantity to continue.`,
    });
  }
}

/* ------------------------------------------------------------------ *
 *  Mutations
 * ------------------------------------------------------------------ */

/**
 * Adds a variant, or increases the existing line.
 *
 * Documented behaviour: adding a variant already in the cart INCREMENTS that
 * line rather than creating a second row — the unique index on
 * (cart_id, variant_id) makes any other outcome impossible anyway, so the
 * `ON CONFLICT DO UPDATE` states the intent explicitly instead of leaving it
 * to an error path.
 *
 * The resulting total is re-checked against availability inside the same
 * transaction, so two tabs each adding the last unit cannot combine into a
 * line of two.
 */
export type AddResult = {
  cartId: string;
  variantId: string;
  quantity: number;
  /** True when a retry replayed an earlier result instead of adding again. */
  replayed: boolean;
};

export async function addToCart(
  owner: Owner,
  input: { variantId: string; quantity: number },
  /**
   * Client-supplied key identifying ONE logical add action.
   *
   * Reused across retries of that action, new for a genuinely new one. When
   * omitted the add applies unconditionally, preserving the previous
   * behaviour for callers that have no key to offer.
   */
  operationKey?: string
): Promise<AddResult> {
  return withTransaction(
    async (tx) => {
      const apply = async (): Promise<{ cartId: string; variantId: string; quantity: number }> =>
        applyAddToCart(owner, input, tx);

      if (!operationKey) {
        const result = await apply();
        return { ...result, replayed: false };
      }

      // The record and the quantity change commit together, so a retry can
      // never find a completed key whose increment did not land, nor an
      // increment whose key did not.
      const outcome = await withTransactionalIdempotency(
        {
          scope: CART_ADD_SCOPE,
          key: deriveOperationKey(owner, operationKey),
          userId: idempotencyUserId(owner),
          payload: { variantId: input.variantId, quantity: input.quantity },
        },
        tx,
        apply
      );

      return { ...outcome.value, replayed: outcome.status === 'replayed' };
    },
    { name: 'cart.addToCart' }
  );
}

/**
 * The add itself, with no idempotency concerns.
 *
 * Exported so the wishlist move can perform its add inside the SAME
 * transaction rather than calling `addToCart`, which would open a second one.
 */
/**
 * A cart holds one currency.
 *
 * `Minor` carries no currency, so every subtotal in this module is a plain
 * `reduce` over line totals. Nothing stopped a ₹220 line and a $165 line
 * sharing a cart, and the sum then read "385" under whichever label line [0]
 * happened to carry. Refusing the add is the only point at which the customer
 * can still be told something useful; after that the bag is already wrong.
 *
 * The cart row's own `currency` is not the reference — it is written as 'INR'
 * when the cart is created, so comparing against it would reject the first
 * USD item into an empty bag. The established currency is whatever the
 * surviving lines actually hold; an empty cart adopts the first line's.
 */
export async function assertCartCurrency(
  cartId: string,
  currency: string,
  tx: Tx
): Promise<void> {
  const rows = await tx
    .select({ currency: cartItems.currency })
    .from(cartItems)
    .where(eq(cartItems.cartId, cartId));

  const agreement = resolveSingleCurrency(rows.map((r) => r.currency));

  if (!agreement.ok) {
    // Pre-existing mixed cart: say so rather than adding to the confusion.
    throw AppError.validation(mixedCurrencyMessage(agreement.currencies));
  }

  if (agreement.currency === null) {
    // First line decides. Keep the cart row in step so later reads agree.
    await tx.update(carts).set({ currency }).where(eq(carts.id, cartId));
    return;
  }

  if (agreement.currency !== currency) {
    throw AppError.validation(
      `Your bag is priced in ${agreement.currency} and this item is priced in ${currency}. Place a separate order, or empty the bag first.`
    );
  }
}

export async function applyAddToCart(
  owner: Owner,
  input: { variantId: string; quantity: number },
  tx: Tx
): Promise<{ cartId: string; variantId: string; quantity: number }> {
    /*
     * Sequential, deliberately.
     *
     * These two lookups are independent and `Promise.all` is the obvious
     * move — but a transaction is one connection, and node-postgres queues
     * queries on a connection rather than running them at once. The query
     * log confirms it: both still arrive one after the other. Wrapping them
     * buys nothing and reads as if it does, which is worse than leaving
     * them plain.
     *
     * Cutting the real cost here means issuing fewer statements, not
     * issuing them differently. See `getCartView` below for one that went.
     */
    const variant = await loadAddableVariant(input.variantId, tx);
    const cartId = await ensureCart(owner, tx);
    await assertCartCurrency(cartId, variant.currency, tx);

    const [existing] = await tx
      .select({ quantity: cartItems.quantity })
      .from(cartItems)
      .where(and(eq(cartItems.cartId, cartId), eq(cartItems.variantId, input.variantId)))
      .limit(1);

    const total = (existing?.quantity ?? 0) + input.quantity;
    if (total > MAX_LINE_QUANTITY) {
      throw AppError.validation(`A single line may not exceed ${MAX_LINE_QUANTITY} units.`);
    }
    assertWithinAvailability(total, variant.available, variant.sku);

    await tx
      .insert(cartItems)
      .values({
        cartId,
        variantId: input.variantId,
        quantity: input.quantity,
        unitPriceSnapshot: variant.price,
        currency: variant.currency,
      })
      .onConflictDoUpdate({
        target: [cartItems.cartId, cartItems.variantId],
        set: {
          quantity: sql`${cartItems.quantity} + ${input.quantity}`,
          updatedAt: new Date(),
        },
      });

    await touchCart(cartId, tx);

    log().info('cart.item_added', {
      owner: describeOwner(owner),
      variantId: input.variantId,
      quantity: input.quantity,
    });

    return { cartId, variantId: input.variantId, quantity: total };
}

/**
 * Sets a line to an absolute quantity.
 *
 * Absolute, not a delta, so the last successful write wins and two tabs
 * cannot compound each other's increments into a quantity neither asked for.
 * The customer sees a number and sets that number.
 */
export async function updateCartItemQuantity(
  owner: Owner,
  input: { variantId: string; quantity: number }
): Promise<{ cartId: string; variantId: string; quantity: number }> {
  return withTransaction(
    async (tx) => {
      const cartId = await findCart(owner, tx);
      if (!cartId) throw AppError.notFound('cart');

      const [line] = await tx
        .select({ id: cartItems.id })
        .from(cartItems)
        .where(and(eq(cartItems.cartId, cartId), eq(cartItems.variantId, input.variantId)))
        .limit(1);
      if (!line) throw AppError.notFound('cart item');

      const variant = await loadAddableVariant(input.variantId, tx);
      assertWithinAvailability(input.quantity, variant.available, variant.sku);

      await tx
        .update(cartItems)
        .set({ quantity: input.quantity, updatedAt: new Date() })
        .where(eq(cartItems.id, line.id));

      await touchCart(cartId, tx);
      return { cartId, variantId: input.variantId, quantity: input.quantity };
    },
    { name: 'cart.updateQuantity' }
  );
}

/** Removes one line. Removing something that is already gone is not an error. */
export async function removeCartItem(
  owner: Owner,
  variantId: string
): Promise<{ cartId: string; removed: boolean }> {
  return withTransaction(
    async (tx) => {
      const cartId = await findCart(owner, tx);
      if (!cartId) throw AppError.notFound('cart');

      const deleted = await tx
        .delete(cartItems)
        .where(and(eq(cartItems.cartId, cartId), eq(cartItems.variantId, variantId)))
        .returning({ id: cartItems.id });

      if (deleted.length > 0) await touchCart(cartId, tx);
      return { cartId, removed: deleted.length > 0 };
    },
    { name: 'cart.removeItem' }
  );
}

export async function clearCart(owner: Owner): Promise<{ cartId: string; removed: number }> {
  return withTransaction(
    async (tx) => {
      const cartId = await findCart(owner, tx);
      if (!cartId) throw AppError.notFound('cart');

      const deleted = await tx
        .delete(cartItems)
        .where(eq(cartItems.cartId, cartId))
        .returning({ id: cartItems.id });

      await touchCart(cartId, tx);
      return { cartId, removed: deleted.length };
    },
    { name: 'cart.clear' }
  );
}

/** Bumps `version` so a client holding a stale snapshot can detect it. */
async function touchCart(cartId: string, tx: Tx): Promise<void> {
  await tx
    .update(carts)
    .set({ version: sql`${carts.version} + 1`, updatedAt: new Date() })
    .where(eq(carts.id, cartId));
}

/* ------------------------------------------------------------------ *
 *  Guest -> account merge
 * ------------------------------------------------------------------ */

export type MergeOutcome = {
  cartId: string;
  merged: number;
  /** Lines that could not be carried over, with the reason. */
  skipped: { variantId: string; sku: string | null; reason: string }[];
  /** Lines carried over at a lower quantity than the guest cart held. */
  reduced: { variantId: string; sku: string; requested: number; applied: number }[];
};

/**
 * Folds a guest cart into the signed-in customer's cart.
 *
 * Merge rule, stated once: quantities are SUMMED, then capped at current
 * availability. Summing is what a shopper expects — two of something in each
 * cart is four — and the cap is what stops the sum promising stock that does
 * not exist. A line that cannot be carried over at all is REPORTED, never
 * silently dropped.
 *
 * Safe to repeat: the guest cart is marked `merged` in the same transaction,
 * so a second call finds nothing to do and returns an empty result. A
 * duplicated request therefore cannot double the quantities.
 *
 * The guest cart is located by token hash only. There is no path by which a
 * caller can name someone else's cart, and the destination is always the
 * authenticated user from the verified session.
 */
export async function mergeGuestCart(
  userId: string,
  guestTokenHash: string
): Promise<MergeOutcome> {
  return withTransaction(
    async (tx) => {
      const userCartId = await ensureCart({ kind: 'user', userId }, tx);

      const [guestCart] = await tx
        .select({ id: carts.id })
        .from(carts)
        .where(
          and(eq(carts.anonymousTokenHash, guestTokenHash), eq(carts.status, 'active'))
        )
        .limit(1);

      if (!guestCart || guestCart.id === userCartId) {
        return { cartId: userCartId, merged: 0, skipped: [], reduced: [] };
      }

      const guestLines = await tx
        .select({ variantId: cartItems.variantId, quantity: cartItems.quantity })
        .from(cartItems)
        .where(eq(cartItems.cartId, guestCart.id));

      const skipped: MergeOutcome['skipped'] = [];
      const reduced: MergeOutcome['reduced'] = [];
      let merged = 0;

      for (const line of guestLines) {
        let variant: AddableVariant;
        try {
          variant = await loadAddableVariant(line.variantId, tx);
        } catch (e) {
          skipped.push({
            variantId: line.variantId,
            sku: null,
            reason: e instanceof AppError ? e.message : 'No longer available.',
          });
          continue;
        }

        const [mine] = await tx
          .select({ quantity: cartItems.quantity })
          .from(cartItems)
          .where(and(eq(cartItems.cartId, userCartId), eq(cartItems.variantId, line.variantId)))
          .limit(1);

        const wanted = (mine?.quantity ?? 0) + line.quantity;
        const applied = Math.min(wanted, variant.available, MAX_LINE_QUANTITY);

        if (applied === 0) {
          skipped.push({
            variantId: line.variantId,
            sku: variant.sku,
            reason: 'Out of stock.',
          });
          continue;
        }

        if (applied < wanted) {
          reduced.push({
            variantId: line.variantId,
            sku: variant.sku,
            requested: wanted,
            applied,
          });
        }

        await tx
          .insert(cartItems)
          .values({
            cartId: userCartId,
            variantId: line.variantId,
            quantity: applied,
            unitPriceSnapshot: variant.price,
            currency: variant.currency,
          })
          .onConflictDoUpdate({
            target: [cartItems.cartId, cartItems.variantId],
            set: { quantity: applied, updatedAt: new Date() },
          });

        merged += 1;
      }

      // Retire the guest cart inside the same transaction. This is what makes
      // a repeated merge a no-op rather than a doubling.
      //
      // The row is reassigned to the account rather than left ownerless:
      // `carts_owner_present` requires a user or a token, and detaching the
      // token is the whole point — a token that still resolves is a token
      // that can merge again. `carts_one_active_per_user_uq` is partial on
      // status = 'active', so a second row at status 'merged' is permitted
      // and keeps the history of where those lines came from.
      await tx.delete(cartItems).where(eq(cartItems.cartId, guestCart.id));
      await tx
        .update(carts)
        .set({
          status: 'merged',
          userId,
          anonymousTokenHash: null,
          updatedAt: new Date(),
        })
        .where(eq(carts.id, guestCart.id));

      await touchCart(userCartId, tx);

      log().info('cart.guest_merged', {
        userId,
        merged,
        skipped: skipped.length,
        reduced: reduced.length,
      });

      return { cartId: userCartId, merged, skipped, reduced };
    },
    { name: 'cart.mergeGuest' }
  );
}

/** Variant ids currently in the owner's cart — used by the wishlist view. */
export async function cartVariantIds(owner: Owner, exec: Executor = getDb()): Promise<string[]> {
  const cartId = await findCart(owner, exec);
  if (!cartId) return [];

  const db = exec as ReturnType<typeof getDb>;
  const rows = await db
    .select({ variantId: cartItems.variantId })
    .from(cartItems)
    .where(eq(cartItems.cartId, cartId));
  return rows.map((r) => r.variantId);
}

