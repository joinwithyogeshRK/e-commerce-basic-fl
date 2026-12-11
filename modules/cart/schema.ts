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
import { productVariants } from '@/modules/catalog/schema';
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
    anonymousToken: varchar('anonymous_token', { length: 64 }),
    status: cartStatusEnum('status').notNull().default('active'),
    currency: varchar('currency', { length: 3 }).notNull().default('INR'),
    version: integer('version').notNull().default(1),
    expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'date' }),
    ...timestamps,
  },
  (t) => [
    // One active cart per signed-in customer; partial so historical carts stay.
    uniqueIndex('carts_one_active_per_user_uq')
      .on(t.userId)
      .where(sql`${t.status} = 'active' AND ${t.userId} IS NOT NULL`),
    uniqueIndex('carts_anonymous_token_uq')
      .on(t.anonymousToken)
      .where(sql`${t.anonymousToken} IS NOT NULL`),
    index('carts_status_idx').on(t.status),
    check(
      'carts_owner_present',
      sql`${t.userId} IS NOT NULL OR ${t.anonymousToken} IS NOT NULL`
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

export const wishlists = pgTable(
  'wishlists',
  {
    id: primaryId(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 120 }).notNull().default('Saved items'),
    ...timestamps,
  },
  (t) => [index('wishlists_user_idx').on(t.userId)]
);

export const wishlistItems = pgTable(
  'wishlist_items',
  {
    id: primaryId(),
    wishlistId: uuid('wishlist_id')
      .notNull()
      .references(() => wishlists.id, { onDelete: 'cascade' }),
    variantId: uuid('variant_id')
      .notNull()
      .references(() => productVariants.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('wishlist_items_uq').on(t.wishlistId, t.variantId)]
);

export const cartsRelations = relations(carts, ({ one, many }) => ({
  user: one(users, { fields: [carts.userId], references: [users.id] }),
  items: many(cartItems),
}));

export const cartItemsRelations = relations(cartItems, ({ one }) => ({
  cart: one(carts, { fields: [cartItems.cartId], references: [carts.id] }),
  variant: one(productVariants, {
    fields: [cartItems.variantId],
    references: [productVariants.id],
  }),
}));
