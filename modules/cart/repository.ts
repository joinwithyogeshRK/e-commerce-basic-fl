import { desc, eq, sql } from 'drizzle-orm';
import { getDb, type Executor } from '@/core/db/client';
import { resolveSingleCurrency, type Minor } from '@/core/money';
import { productImages, productVariants, products } from '@/modules/catalog/schema';
import { inventory } from '@/modules/inventory/schema';
import { availableSql } from '@/modules/inventory/availability';
import { cartItems, carts, wishlistItems } from './schema';
import { findCart } from './cart-service';
import { findWishlist } from './wishlist-service';
import type { Owner } from './identity';

/**
 * Cart and wishlist reads.
 *
 * Every price here is the LIVE variant price read from the database at read
 * time. `unitPriceSnapshot` is returned alongside it only so the UI can say
 * "this changed since you added it"; it is never the price shown as current,
 * and no client value is involved in either.
 *
 * Availability is re-evaluated on every read through `availableSql`, so a
 * cart assembled yesterday reflects today's stock. A line whose variant or
 * product has since been withdrawn is reported as unavailable and kept — the
 * customer is told, rather than finding the item silently gone.
 */

const db = () => getDb();

export type CartLineView = {
  variantId: string;
  productId: string;
  productTitle: string;
  productSlug: string;
  sku: string;
  /** Selectable options only; `colorHex` is display metadata. */
  options: Record<string, string>;
  imageUrl: string | null;
  imageAlt: string | null;
  quantity: number;
  /** Live price, in minor units. */
  unitPrice: Minor;
  /** Price when the item was added, for the changed-since indicator. */
  addedAtPrice: Minor;
  priceChanged: boolean;
  compareAtPrice: Minor | null;
  currency: string;
  lineTotal: Minor;
  /** Sellable units right now. Null when the variant is untracked. */
  available: number | null;
  availability: 'ok' | 'limited' | 'out_of_stock' | 'unavailable';
  /** Plain-language reason when not `ok`. */
  issue: string | null;
};

export type CartView = {
  cartId: string | null;
  version: number;
  currency: string;
  lines: CartLineView[];
  /** Sum of purchasable lines only. Not an order total. */
  subtotal: Minor;
  totalQuantity: number;
  hasIssues: boolean;
};

export const EMPTY_CART: CartView = {
  cartId: null,
  version: 0,
  currency: 'INR',
  lines: [],
  subtotal: 0 as Minor,
  totalQuantity: 0,
  hasIssues: false,
};

const primaryImage = (table: typeof products) => sql<string | null>`(
  SELECT i.url FROM ${productImages} i
  WHERE i.product_id = ${table}.id
  ORDER BY i.is_primary DESC, i.position ASC, i.id ASC
  LIMIT 1
)`;

const primaryImageAlt = (table: typeof products) => sql<string | null>`(
  SELECT i.alt FROM ${productImages} i
  WHERE i.product_id = ${table}.id
  ORDER BY i.is_primary DESC, i.position ASC, i.id ASC
  LIMIT 1
)`;

function selectableOptions(raw: unknown): Record<string, string> {
  const options = (raw ?? {}) as Record<string, string>;
  return Object.fromEntries(
    Object.entries(options).filter(([key]) => key !== 'colorHex' && key !== 'colourHex')
  );
}

/**
 * The owner's cart, hydrated.
 *
 * Returns an empty view rather than throwing when no cart exists: a shopper
 * who has never added anything has an empty bag, not an error.
 */
export async function getCartView(
  owner: Owner,
  exec: Executor = db(),
  /**
   * The cart's id, when the caller already knows it.
   *
   * Every write path ends by re-reading the cart to return it, and each one
   * was looking the cart up again by owner — a round trip spent rediscovering
   * something the write had just told it. The whole add is sixteen sequential
   * statements against a database in another region, so a free one is worth
   * removing. Omitted, this looks the cart up as before.
   */
  knownCartId?: string
): Promise<CartView> {
  const d = exec as ReturnType<typeof getDb>;

  const cartId = knownCartId ?? (await findCart(owner, d));
  if (!cartId) return EMPTY_CART;

  const [cart] = await d
    .select({ version: carts.version, currency: carts.currency })
    .from(carts)
    .where(eq(carts.id, cartId))
    .limit(1);

  const rows = await d
    .select({
      variantId: cartItems.variantId,
      quantity: cartItems.quantity,
      addedAtPrice: cartItems.unitPriceSnapshot,
      productId: products.id,
      productTitle: products.title,
      productSlug: products.slug,
      productStatus: products.status,
      productDeletedAt: products.deletedAt,
      sku: productVariants.sku,
      options: productVariants.options,
      unitPrice: productVariants.price,
      compareAtPrice: productVariants.compareAtPrice,
      currency: productVariants.currency,
      variantActive: productVariants.isActive,
      variantDeletedAt: productVariants.deletedAt,
      imageUrl: primaryImage(products),
      imageAlt: primaryImageAlt(products),
      available: sql<number | null>`(
        SELECT ${availableSql} FROM ${inventory}
        WHERE ${inventory.variantId} = ${productVariants}.id
        LIMIT 1
      )`,
      addedAt: cartItems.createdAt,
    })
    .from(cartItems)
    .innerJoin(productVariants, eq(productVariants.id, cartItems.variantId))
    .innerJoin(products, eq(products.id, productVariants.productId))
    .where(eq(cartItems.cartId, cartId))
    .orderBy(desc(cartItems.createdAt));

  /**
   * Which currency this bag is in, when the rows do not agree.
   *
   * Agreement is the normal case and keeps its existing behaviour exactly.
   * A disagreement is a data fault — `assertCartCurrency` now refuses to
   * create one — but carts assembled before that guard existed still have to
   * render, and the customer has to be able to repair them. So rather than
   * labelling the sum with whichever row sorted first, one currency is held
   * to be the bag's and every line outside it is flagged as an issue. Flagged
   * lines already contribute nothing to the subtotal and already set
   * `hasIssues`, which is already what blocks checkout.
   *
   * The cart row wins when any line agrees with it, because `addToCart` keeps
   * it in step with the first line added; otherwise the newest line does, so
   * the choice is deterministic either way and never depends on row order.
   */
  const agreement = resolveSingleCurrency(rows.map((r) => r.currency));
  const bagCurrency = agreement.ok
    ? agreement.currency
    : rows.some((r) => r.currency === cart?.currency)
      ? (cart?.currency ?? null)
      : (rows[0]?.currency ?? null);

  const lines: CartLineView[] = rows.map((r) => {
    const withdrawn =
      !!r.variantDeletedAt ||
      !r.variantActive ||
      !!r.productDeletedAt ||
      r.productStatus !== 'active';

    const available = r.available === null ? null : Number(r.available);

    let availability: CartLineView['availability'] = 'ok';
    let issue: string | null = null;

    if (!agreement.ok && r.currency !== bagCurrency) {
      // Not "out of stock" — the item is fine, it just cannot be added to this
      // total. Naming both currencies is what makes the fix obvious.
      availability = 'unavailable';
      issue = `Priced in ${r.currency}; this bag is in ${bagCurrency}. Remove it to continue.`;
    } else if (withdrawn) {
      availability = 'unavailable';
      issue = 'No longer available.';
    } else if (available === null) {
      // Untracked: we do not know we have it, so it cannot be checked out.
      availability = 'unavailable';
      issue = 'Not currently available to order.';
    } else if (available === 0) {
      availability = 'out_of_stock';
      issue = 'Out of stock.';
    } else if (r.quantity > available) {
      availability = 'limited';
      issue = `Only ${available} available.`;
    }

    const purchasable = availability === 'ok';

    return {
      variantId: r.variantId,
      productId: r.productId,
      productTitle: r.productTitle,
      productSlug: r.productSlug,
      sku: r.sku,
      options: selectableOptions(r.options),
      imageUrl: r.imageUrl ?? null,
      imageAlt: r.imageAlt ?? null,
      quantity: r.quantity,
      unitPrice: r.unitPrice,
      addedAtPrice: r.addedAtPrice,
      priceChanged: Number(r.unitPrice) !== Number(r.addedAtPrice),
      compareAtPrice: r.compareAtPrice,
      currency: r.currency,
      lineTotal: ((purchasable ? Number(r.unitPrice) * r.quantity : 0) as Minor),
      available,
      availability,
      issue,
    };
  });

  // Only purchasable lines contribute. An unavailable line must not inflate a
  // number the customer reads as what they are about to spend.
  const subtotal = lines.reduce((sum, l) => sum + Number(l.lineTotal), 0) as Minor;

  return {
    cartId,
    version: cart?.version ?? 1,
    currency: bagCurrency ?? cart?.currency ?? 'INR',
    lines,
    subtotal,
    totalQuantity: lines.reduce((n, l) => n + l.quantity, 0),
    hasIssues: lines.some((l) => l.availability !== 'ok'),
  };
}

/* ------------------------------------------------------------------ *
 *  Wishlist
 * ------------------------------------------------------------------ */

export type WishlistItemView = {
  productId: string;
  productTitle: string;
  productSlug: string;
  imageUrl: string | null;
  imageAlt: string | null;
  minPrice: Minor | null;
  maxPrice: Minor | null;
  compareAtPrice: Minor | null;
  currency: string;
  available: boolean;
  issue: string | null;
  /** True when the customer must pick options before adding to the bag. */
  requiresVariantSelection: boolean;
  /** The single option-less variant, when there is one. */
  defaultVariantId: string | null;
  inCart: boolean;
  savedAt: Date;
};

export async function getWishlistView(
  owner: Owner,
  exec: Executor = db()
): Promise<WishlistItemView[]> {
  const d = exec as ReturnType<typeof getDb>;

  const wishlistId = await findWishlist(owner, d);
  if (!wishlistId) return [];

  const cartId = await findCart(owner, d);

  const rows = await d
    .select({
      productId: products.id,
      productTitle: products.title,
      productSlug: products.slug,
      productStatus: products.status,
      productDeletedAt: products.deletedAt,
      minPrice: products.minPrice,
      maxPrice: products.maxPrice,
      currency: products.currency,
      savedAt: wishlistItems.createdAt,
      imageUrl: primaryImage(products),
      imageAlt: primaryImageAlt(products),
      compareAtPrice: sql<string | null>`(
        SELECT MIN(v.compare_at_price) FROM ${productVariants} v
        WHERE v.product_id = ${products}.id
          AND v.is_active = true AND v.deleted_at IS NULL
          AND v.compare_at_price IS NOT NULL
      )`,
      /** Live variants that carry at least one selectable option. */
      selectableVariants: sql<number>`(
        SELECT COUNT(*)::int FROM ${productVariants} v
        WHERE v.product_id = ${products}.id
          AND v.is_active = true AND v.deleted_at IS NULL
          AND (
            SELECT COUNT(*) FROM jsonb_object_keys(v.options) k
            WHERE k NOT IN ('colorHex', 'colourHex')
          ) > 0
      )`,
      liveVariants: sql<number>`(
        SELECT COUNT(*)::int FROM ${productVariants} v
        WHERE v.product_id = ${products}.id
          AND v.is_active = true AND v.deleted_at IS NULL
      )`,
      defaultVariantId: sql<string | null>`(
        SELECT v.id FROM ${productVariants} v
        WHERE v.product_id = ${products}.id
          AND v.is_active = true AND v.deleted_at IS NULL
        ORDER BY v.position ASC, v.id ASC
        LIMIT 1
      )`,
      inCart: sql<boolean>`${
        cartId
          ? sql`EXISTS (
              SELECT 1 FROM ${cartItems} ci
              JOIN ${productVariants} cv ON cv.id = ci.variant_id
              WHERE ci.cart_id = ${cartId} AND cv.product_id = ${products}.id
            )`
          : sql`false`
      }`,
    })
    .from(wishlistItems)
    .innerJoin(products, eq(products.id, wishlistItems.productId))
    .where(eq(wishlistItems.wishlistId, wishlistId))
    .orderBy(desc(wishlistItems.createdAt));

  return rows.map((r) => {
    const withdrawn = !!r.productDeletedAt || r.productStatus !== 'active';
    const liveVariants = Number(r.liveVariants);
    const selectable = Number(r.selectableVariants);

    let issue: string | null = null;
    if (withdrawn) issue = 'No longer available.';
    else if (liveVariants === 0) issue = 'Currently unavailable.';

    return {
      productId: r.productId,
      productTitle: r.productTitle,
      productSlug: r.productSlug,
      imageUrl: r.imageUrl ?? null,
      imageAlt: r.imageAlt ?? null,
      minPrice: r.minPrice,
      maxPrice: r.maxPrice,
      compareAtPrice:
        r.compareAtPrice === null ? null : (Math.round(Number(r.compareAtPrice) * 100) as Minor),
      currency: r.currency,
      available: !withdrawn && liveVariants > 0,
      issue,
      // One option-less variant can be added directly; anything else is a
      // choice the customer has to make.
      requiresVariantSelection: selectable > 0 || liveVariants > 1,
      defaultVariantId:
        selectable === 0 && liveVariants === 1 ? (r.defaultVariantId ?? null) : null,
      inCart: Boolean(r.inCart),
      savedAt: r.savedAt,
    };
  });
}

/** Saved product ids, for rendering heart state across the storefront. */
export async function getWishlistProductIds(
  owner: Owner,
  exec: Executor = db()
): Promise<string[]> {
  const d = exec as ReturnType<typeof getDb>;
  const wishlistId = await findWishlist(owner, d);
  if (!wishlistId) return [];

  const rows = await d
    .select({ productId: wishlistItems.productId })
    .from(wishlistItems)
    .where(eq(wishlistItems.wishlistId, wishlistId));
  return rows.map((r) => r.productId);
}

