import { z } from 'zod';

/**
 * Cart and wishlist input contract.
 *
 * Note what is ABSENT: no price, no currency, no cart id, no user id, no
 * availability. Every one of those is decided by the server. A request says
 * which variant and how many; nothing else it could claim would be trusted.
 */

/** 999 matches the `cart_items_quantity_sane` CHECK constraint. */
export const MAX_QUANTITY = 999;

const quantity = z
  .int()
  .min(1, 'Quantity must be at least 1.')
  .max(MAX_QUANTITY, `Quantity may not exceed ${MAX_QUANTITY}.`);

/**
 * Identifies ONE logical action, so a retry of it is not a second action.
 *
 * Client-supplied and opaque to the server, which binds it to the resolved
 * owner before use — see `modules/cart/idempotency.ts`. Bounded so it cannot
 * be used to write arbitrary volume into the idempotency table.
 */
export const operationKeySchema = z
  .string()
  .trim()
  .min(8, 'An operation key must be at least 8 characters.')
  .max(128)
  .regex(/^[A-Za-z0-9._:-]+$/, 'An operation key may contain letters, digits and . _ : -');

export const addToCartSchema = z.object({
  variantId: z.uuid(),
  quantity: quantity.default(1),
  /** Optional: an add without one applies unconditionally, as before. */
  operationKey: operationKeySchema.optional(),
});

export const updateCartItemSchema = z.object({
  variantId: z.uuid(),
  /** Absolute, not a delta — the last successful write wins. */
  quantity,
});

export const removeCartItemSchema = z.object({
  variantId: z.uuid(),
});

export const addToWishlistSchema = z.object({
  productId: z.uuid(),
});

export const removeFromWishlistSchema = z.object({
  productId: z.uuid(),
});

export const moveToCartSchema = z.object({
  productId: z.uuid(),
  /**
   * Optional: omitted only when the product has a single option-less
   * variant. The server refuses to guess otherwise.
   */
  variantId: z.uuid().nullish(),
  quantity: quantity.default(1),
  operationKey: operationKeySchema.optional(),
});

export type AddToCartInput = z.infer<typeof addToCartSchema>;
export type UpdateCartItemInput = z.infer<typeof updateCartItemSchema>;
export type RemoveCartItemInput = z.infer<typeof removeCartItemSchema>;
export type AddToWishlistInput = z.infer<typeof addToWishlistSchema>;
export type RemoveFromWishlistInput = z.infer<typeof removeFromWishlistSchema>;
export type MoveToCartInput = z.infer<typeof moveToCartSchema>;
