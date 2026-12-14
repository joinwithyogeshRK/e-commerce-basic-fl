import { relations, sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  pgEnum,
  pgTable,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { createdAt, money, primaryId, timestamps } from '@/core/db/types';
import { productVariants, products } from '@/modules/catalog/schema';
import { users } from '@/modules/identity/schema';

export const cartStatusEnum = pgEnum('cart_status', ['active', 'converted', 'abandoned', 'merged']);

/**
 * Server-owned cart.
 *
 * The cart lives in the database, not the browser, because the same customer
 * may have two tabs, a phone and a laptop open at once. `version` gives us
 * optimistic concurrency: a mutation carrying a stale version is rejected so
 * the client can refetch instead of silently clobbering a sibling tab.
 *
 * Anonymous carts are keyed by an opaque cookie token and are claimed by a
 * user on login, which is when a merge happens.
 */
export const carts = pgTable(
  'carts',
  {
    id: primaryId(),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
    /**
     * SHA-256 of the guest cookie token, never the token itself.
     *
     * Same treatment as `sessions.token_hash`: a leaked database dump then
     * yields no usable cart cookie. The column is a lookup key, so the hash
     * is unsalted — it is matched, not verified against a password.
     */
    anonymousTokenHash: varchar('anonymous_token_hash', { length: 64 }),
    status: cartStatusEnum('status').notNull().default('active'),
    currency: varchar('currency', { length: 3 }).notNull().default('INR'),
    version: integer('version').notNull().default(1),
    /**
     * When a GUEST cart may be deleted. Null for a signed-in customer's cart,
     * which belongs to an account and is that account's to keep.
     *
     * Set at creation to match the cookie's lifetime exactly, so a cart never
     * outlives the only thing that can reach it and never dies while a live
     * cookie still points at it.
     */
    expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'date' }),
    ...timestamps,
  },
  (t) => [
    // Drives the cleanup scan without walking every cart.
    index('carts_guest_expiry_idx')
      .on(t.expiresAt)
      .where(sql`${t.userId} IS NULL AND ${t.expiresAt} IS NOT NULL`),
    // One active cart per signed-in customer; partial so historical carts stay.
    uniqueIndex('carts_one_active_per_user_uq')
      .on(t.userId)
      .where(sql`${t.status} = 'active' AND ${t.userId} IS NOT NULL`),
    uniqueIndex('carts_anonymous_token_uq')
      .on(t.anonymousTokenHash)
      .where(sql`${t.anonymousTokenHash} IS NOT NULL`),
    index('carts_status_idx').on(t.status),
    check(
      'carts_owner_present',
      sql`${t.userId} IS NOT NULL OR ${t.anonymousTokenHash} IS NOT NULL`
    ),
  ]
);

/**
 * `unitPriceSnapshot` records the price the customer was shown. Checkout
 * re-reads the live price and surfaces a confirmation when it has moved —
 * a cart must never be able to dictate the price charged.
 */
export const cartItems = pgTable(
  'cart_items',
  {
    id: primaryId(),
    cartId: uuid('cart_id')
      .notNull()
      .references(() => carts.id, { onDelete: 'cascade' }),
    variantId: uuid('variant_id')
      .notNull()
      .references(() => productVariants.id, { onDelete: 'restrict' }),
    quantity: integer('quantity').notNull(),
    unitPriceSnapshot: money('unit_price_snapshot').notNull(),
    currency: varchar('currency', { length: 3 }).notNull().default('INR'),
    ...timestamps,
  },
  (t) => [
    // Adding the same variant twice increments quantity instead of duplicating.
    uniqueIndex('cart_items_cart_variant_uq').on(t.cartId, t.variantId),
    index('cart_items_cart_idx').on(t.cartId),
    check('cart_items_quantity_positive', sql`${t.quantity} > 0`),
    check('cart_items_quantity_sane', sql`${t.quantity} <= 999`),
  ]
);

/**
 * Saved items.
 *
 * Owned by a signed-in customer OR by a guest cookie, mirroring the cart, so
 * a shopper can save something before deciding to sign in. `userId` was
 * previously NOT NULL, which made a guest wishlist impossible.
 */
export const wishlists = pgTable(
  'wishlists',
  {
    id: primaryId(),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
    anonymousTokenHash: varchar('anonymous_token_hash', { length: 64 }),
    name: varchar('name', { length: 120 }).notNull().default('Saved items'),
    /** Same rule as the cart: set for guests, null for accounts. */
    expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'date' }),
    ...timestamps,
  },
  (t) => [
    index('wishlists_user_idx').on(t.userId),
    index('wishlists_guest_expiry_idx')
      .on(t.expiresAt)
      .where(sql`${t.userId} IS NULL AND ${t.expiresAt} IS NOT NULL`),
    uniqueIndex('wishlists_one_per_user_uq')
      .on(t.userId)
      .where(sql`${t.userId} IS NOT NULL`),
    uniqueIndex('wishlists_anonymous_token_uq')
      .on(t.anonymousTokenHash)
      .where(sql`${t.anonymousTokenHash} IS NOT NULL`),
    check(
      'wishlists_owner_present',
      sql`${t.userId} IS NOT NULL OR ${t.anonymousTokenHash} IS NOT NULL`
    ),
  ]
);

/**
 * A saved PRODUCT, not a variant.
 *
 * Saving "that dress" is what a shopper means; the size is chosen when they
 * are ready to buy. The previous revision referenced a variant, which forced
 * a size decision at save time and made a product with three lengths occupy
 * three wishlist rows. Nothing consumed that shape, so it is corrected here.
 *
 * ON DELETE cascade: a product genuinely removed from the catalogue should
 * not leave a dangling saved row. Soft-deleted and unpublished products keep
 * their row and are surfaced as unavailable instead.
 */
export const wishlistItems = pgTable(
  'wishlist_items',
  {
    id: primaryId(),
    wishlistId: uuid('wishlist_id')
      .notNull()
      .references(() => wishlists.id, { onDelete: 'cascade' }),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('wishlist_items_uq').on(t.wishlistId, t.productId),
    index('wishlist_items_product_idx').on(t.productId),
  ]
);

export const cartsRelations = relations(carts, ({ one, many }) => ({
  user: one(users, { fields: [carts.userId], references: [users.id] }),
  items: many(cartItems),
}));

export const wishlistsRelations = relations(wishlists, ({ one, many }) => ({
  user: one(users, { fields: [wishlists.userId], references: [users.id] }),
  items: many(wishlistItems),
}));

export const wishlistItemsRelations = relations(wishlistItems, ({ one }) => ({
  wishlist: one(wishlists, { fields: [wishlistItems.wishlistId], references: [wishlists.id] }),
  product: one(products, { fields: [wishlistItems.productId], references: [products.id] }),
}));

export const cartItemsRelations = relations(cartItems, ({ one }) => ({
  cart: one(carts, { fields: [cartItems.cartId], references: [carts.id] }),
  variant: one(productVariants, {
    fields: [cartItems.variantId],
    references: [productVariants.id],
  }),
}));
