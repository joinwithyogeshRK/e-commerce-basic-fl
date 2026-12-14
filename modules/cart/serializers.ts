import { toNumericString, type Minor } from '@/core/money';
import type { CartView, WishlistItemView } from './repository';

/**
 * Wire representation.
 *
 * Money crosses as a decimal string, never a JSON number — the same rule the
 * catalogue follows. These functions are also the allow-list: no cart id, no
 * owner, no token and no internal row id reaches the browser, so nothing in
 * the response can be replayed as an ownership claim.
 */

const money = (value: Minor | null | undefined): string | null =>
  value === null || value === undefined ? null : toNumericString(value);

export function serializeCart(cart: CartView) {
  return {
    // `cartId` is deliberately omitted: the client never needs it, and an id
    // in a response is an id someone will eventually try to send back.
    version: cart.version,
    currency: cart.currency,
    totalQuantity: cart.totalQuantity,
    /** Sum of purchasable lines. NOT an order total — no tax, no delivery. */
    subtotal: toNumericString(cart.subtotal),
    hasIssues: cart.hasIssues,
    lines: cart.lines.map((l) => ({
      variantId: l.variantId,
      productSlug: l.productSlug,
      productTitle: l.productTitle,
      sku: l.sku,
      options: l.options,
      image: l.imageUrl ? { url: l.imageUrl, alt: l.imageAlt } : null,
      quantity: l.quantity,
      unitPrice: toNumericString(l.unitPrice),
      compareAtPrice: money(l.compareAtPrice),
      priceChanged: l.priceChanged,
      previousPrice: l.priceChanged ? toNumericString(l.addedAtPrice) : null,
      lineTotal: toNumericString(l.lineTotal),
      currency: l.currency,
      availability: l.availability,
      available: l.available,
      issue: l.issue,
    })),
  };
}

export function serializeWishlist(items: WishlistItemView[]) {
  return items.map((w) => ({
    productId: w.productId,
    productSlug: w.productSlug,
    productTitle: w.productTitle,
    image: w.imageUrl ? { url: w.imageUrl, alt: w.imageAlt } : null,
    price: {
      from: money(w.minPrice),
      to: money(w.maxPrice),
      compareAt: money(w.compareAtPrice),
      currency: w.currency,
    },
    available: w.available,
    issue: w.issue,
    requiresVariantSelection: w.requiresVariantSelection,
    defaultVariantId: w.defaultVariantId,
    inCart: w.inCart,
    savedAt: w.savedAt.toISOString(),
  }));
}
