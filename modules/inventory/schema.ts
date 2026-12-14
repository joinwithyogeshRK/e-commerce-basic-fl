import { relations, sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { createdAt, primaryId, timestamps } from '@/core/db/types';
import { productVariants } from '@/modules/catalog/schema';

export const warehouses = pgTable(
  'warehouses',
  {
    id: primaryId(),
    code: varchar('code', { length: 40 }).notNull(),
    name: varchar('name', { length: 160 }).notNull(),
    city: varchar('city', { length: 120 }),
    countryCode: varchar('country_code', { length: 2 }).notNull().default('IN'),
    isActive: boolean('is_active').notNull().default(true),
    ...timestamps,
  },
  (t) => [uniqueIndex('warehouses_code_uq').on(t.code)]
);

/**
 * Stock ledger balance, one row per (variant, warehouse).
 *
 * `onHand` is physical stock. `reserved` is stock promised to in-flight carts
 * and unpaid orders. `safetyStock` is held back from sale.
 *
 * AVAILABLE TO SELL = onHand - reserved - safetyStock, floored at zero.
 *
 * That is the one definition, expressed once in `availability.ts` and used by
 * the reservation path, the admin screens and every read. It is never stored:
 * a derived column cannot drift out of sync with its inputs. (An earlier
 * version of this comment omitted safetyStock and disagreed with the code.)
 *
 * The two CHECK constraints are the real safety net. Even if application code
 * is wrong, Postgres will refuse to let reserved exceed onHand or either go
 * negative, so the worst case is a failed transaction rather than overselling.
 */
export const inventory = pgTable(
  'inventory',
  {
    id: primaryId(),
    variantId: uuid('variant_id')
      .notNull()
      .references(() => productVariants.id, { onDelete: 'cascade' }),
    warehouseId: uuid('warehouse_id')
      .notNull()
      .references(() => warehouses.id, { onDelete: 'restrict' }),
    onHand: integer('on_hand').notNull().default(0),
    reserved: integer('reserved').notNull().default(0),
    /** Stock held back from sale (damaged, quarantined). */
    safetyStock: integer('safety_stock').notNull().default(0),
    reorderPoint: integer('reorder_point').notNull().default(0),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('inventory_variant_warehouse_uq').on(t.variantId, t.warehouseId),
    index('inventory_variant_idx').on(t.variantId),
    check('inventory_on_hand_non_negative', sql`${t.onHand} >= 0`),
    check('inventory_reserved_non_negative', sql`${t.reserved} >= 0`),
    check('inventory_reserved_within_on_hand', sql`${t.reserved} <= ${t.onHand}`),
  ]
);

export const reservationStatusEnum = pgEnum('reservation_status', [
  'held',
  'committed',
  'released',
  'expired',
]);

/**
 * A time-boxed claim on stock.
 *
 * Reservations are created at checkout, not at add-to-cart: holding stock for
 * every browsing cart would strand inventory. They expire, and the expiry
 * sweeper is what makes an abandoned checkout return stock to the pool without
 * human intervention.
 */
export const inventoryReservations = pgTable(
  'inventory_reservations',
  {
    id: primaryId(),
    variantId: uuid('variant_id')
      .notNull()
      .references(() => productVariants.id, { onDelete: 'cascade' }),
    warehouseId: uuid('warehouse_id')
      .notNull()
      .references(() => warehouses.id, { onDelete: 'restrict' }),
    quantity: integer('quantity').notNull(),
    status: reservationStatusEnum('status').notNull().default('held'),
    /** Groups the reservations belonging to one checkout attempt. */
    reservationGroupId: uuid('reservation_group_id').notNull(),
    orderId: uuid('order_id'),
    cartId: uuid('cart_id'),
    userId: uuid('user_id'),
    expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'date' }).notNull(),
    releasedAt: timestamp('released_at', { withTimezone: true, mode: 'date' }),
    committedAt: timestamp('committed_at', { withTimezone: true, mode: 'date' }),
    ...timestamps,
  },
  (t) => [
    index('inventory_reservations_group_idx').on(t.reservationGroupId),
    index('inventory_reservations_order_idx').on(t.orderId),
    // Drives the expiry sweeper: only scans rows that can actually expire.
    index('inventory_reservations_expiry_idx')
      .on(t.expiresAt)
      .where(sql`${t.status} = 'held'`),
    check('inventory_reservations_qty_positive', sql`${t.quantity} > 0`),
  ]
);

export const movementReasonEnum = pgEnum('inventory_movement_reason', [
  'receipt',
  'reservation_hold',
  'reservation_release',
  'reservation_expiry',
  'order_commit',
  'order_cancel',
  'return_restock',
  'manual_adjustment',
  'shrinkage',
]);

/**
 * Append-only audit of every stock change.
 *
 * This is the reconciliation source of truth: summing deltas per variant must
 * reproduce `inventory.onHand`. A nightly job compares the two, which is how
 * we detect a bug that silently corrupts balances instead of discovering it
 * from customer complaints.
 */
export const inventoryMovements = pgTable(
  'inventory_movements',
  {
    id: primaryId(),
    variantId: uuid('variant_id')
      .notNull()
      .references(() => productVariants.id, { onDelete: 'cascade' }),
    warehouseId: uuid('warehouse_id')
      .notNull()
      .references(() => warehouses.id, { onDelete: 'restrict' }),
    /** Signed change applied to on_hand. Reservation moves use 0. */
    onHandDelta: integer('on_hand_delta').notNull().default(0),
    /** Signed change applied to reserved. */
    reservedDelta: integer('reserved_delta').notNull().default(0),
    reason: movementReasonEnum('reason').notNull(),
    referenceType: varchar('reference_type', { length: 40 }),
    referenceId: uuid('reference_id'),
    actorUserId: uuid('actor_user_id'),
    note: text('note'),
    createdAt: createdAt(),
  },
  (t) => [
    index('inventory_movements_variant_idx').on(t.variantId, t.createdAt),
    index('inventory_movements_reference_idx').on(t.referenceType, t.referenceId),
  ]
);

export const inventoryRelations = relations(inventory, ({ one }) => ({
  variant: one(productVariants, {
    fields: [inventory.variantId],
    references: [productVariants.id],
  }),
  warehouse: one(warehouses, { fields: [inventory.warehouseId], references: [warehouses.id] }),
}));

export const inventoryReservationsRelations = relations(inventoryReservations, ({ one }) => ({
  variant: one(productVariants, {
    fields: [inventoryReservations.variantId],
    references: [productVariants.id],
  }),
}));
