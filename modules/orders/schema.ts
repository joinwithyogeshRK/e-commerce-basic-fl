import { relations, sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { createdAt, money, primaryId, timestamps } from '@/core/db/types';
import { productVariants } from '@/modules/catalog/schema';
import { users } from '@/modules/identity/schema';
import { sellers } from '@/modules/sellers/schema';

export const orderStatusEnum = pgEnum('order_status', [
  'pending',
  'confirmed',
  'processing',
  'partially_shipped',
  'shipped',
  'delivered',
  'cancelled',
  'returned',
]);

export const paymentStatusEnum = pgEnum('payment_status', [
  'unpaid',
  'authorized',
  'paid',
  'partially_refunded',
  'refunded',
  'failed',
]);

/**
 * Order header.
 *
 * Totals are stored, not recomputed on read: tax rules, commission and
 * promotions change over time, and a customer's invoice must not change with
 * them. The address is snapshotted as JSON for the same reason — editing a
 * saved address must not rewrite the shipping label on a past order.
 */
export const orders = pgTable(
  'orders',
  {
    id: primaryId(),
    orderNumber: varchar('order_number', { length: 32 }).notNull(),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'restrict' }),
    email: varchar('email', { length: 320 }).notNull(),
    status: orderStatusEnum('status').notNull().default('pending'),
    paymentStatus: paymentStatusEnum('payment_status').notNull().default('unpaid'),
    currency: varchar('currency', { length: 3 }).notNull().default('INR'),

    subtotal: money('subtotal').notNull(),
    discountTotal: money('discount_total').notNull(),
    shippingTotal: money('shipping_total').notNull(),
    taxTotal: money('tax_total').notNull(),
    grandTotal: money('grand_total').notNull(),

    couponCode: varchar('coupon_code', { length: 64 }),
    shippingAddress: jsonb('shipping_address').$type<Record<string, unknown>>().notNull(),
    billingAddress: jsonb('billing_address').$type<Record<string, unknown>>(),

    /** Correlates the order with the reservations that guaranteed its stock. */
    reservationGroupId: uuid('reservation_group_id'),
    placedAt: timestamp('placed_at', { withTimezone: true, mode: 'date' }),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true, mode: 'date' }),
    version: integer('version').notNull().default(1),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('orders_order_number_uq').on(t.orderNumber),
    index('orders_user_created_idx').on(t.userId, t.createdAt),
    index('orders_status_idx').on(t.status),
    index('orders_reservation_group_idx').on(t.reservationGroupId),
    check('orders_totals_non_negative', sql`${t.grandTotal} >= 0 AND ${t.subtotal} >= 0`),
  ]
);

/**
 * Line items carry `sellerId` so a marketplace order spanning several sellers
 * can be split into per-seller fulfilment without re-deriving ownership, and
 * so a seller query can filter lines without reading other sellers' rows.
 */
export const orderItems = pgTable(
  'order_items',
  {
    id: primaryId(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'restrict' }),
    sellerId: uuid('seller_id')
      .notNull()
      .references(() => sellers.id, { onDelete: 'restrict' }),
    variantId: uuid('variant_id')
      .notNull()
      .references(() => productVariants.id, { onDelete: 'restrict' }),

    /** Snapshots: the catalog may be edited or archived after purchase. */
    productTitle: varchar('product_title', { length: 300 }).notNull(),
    variantTitle: varchar('variant_title', { length: 200 }),
    sku: varchar('sku', { length: 80 }).notNull(),
    imageUrl: text('image_url'),

    quantity: integer('quantity').notNull(),
    unitPrice: money('unit_price').notNull(),
    lineSubtotal: money('line_subtotal').notNull(),
    lineDiscount: money('line_discount').notNull(),
    lineTax: money('line_tax').notNull(),
    lineTotal: money('line_total').notNull(),
    commissionBps: integer('commission_bps').notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [
    index('order_items_order_idx').on(t.orderId),
    index('order_items_seller_idx').on(t.sellerId, t.createdAt),
    index('order_items_variant_idx').on(t.variantId),
    check('order_items_quantity_positive', sql`${t.quantity} > 0`),
  ]
);

export const orderStatusHistory = pgTable(
  'order_status_history',
  {
    id: primaryId(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    fromStatus: orderStatusEnum('from_status'),
    toStatus: orderStatusEnum('to_status').notNull(),
    note: text('note'),
    actorUserId: uuid('actor_user_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  (t) => [index('order_status_history_order_idx').on(t.orderId, t.createdAt)]
);

export const shipmentStatusEnum = pgEnum('shipment_status', [
  'pending',
  'dispatched',
  'in_transit',
  'delivered',
  'failed',
  'returned',
]);

export const shipments = pgTable(
  'shipments',
  {
    id: primaryId(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'restrict' }),
    sellerId: uuid('seller_id')
      .notNull()
      .references(() => sellers.id, { onDelete: 'restrict' }),
    status: shipmentStatusEnum('status').notNull().default('pending'),
    carrier: varchar('carrier', { length: 120 }),
    trackingNumber: varchar('tracking_number', { length: 128 }),
    shippedAt: timestamp('shipped_at', { withTimezone: true, mode: 'date' }),
    deliveredAt: timestamp('delivered_at', { withTimezone: true, mode: 'date' }),
    ...timestamps,
  },
  (t) => [
    index('shipments_order_idx').on(t.orderId),
    index('shipments_seller_idx').on(t.sellerId, t.status),
  ]
);

export const shipmentItems = pgTable(
  'shipment_items',
  {
    id: primaryId(),
    shipmentId: uuid('shipment_id')
      .notNull()
      .references(() => shipments.id, { onDelete: 'cascade' }),
    orderItemId: uuid('order_item_id')
      .notNull()
      .references(() => orderItems.id, { onDelete: 'restrict' }),
    quantity: integer('quantity').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('shipment_items_uq').on(t.shipmentId, t.orderItemId),
    check('shipment_items_quantity_positive', sql`${t.quantity} > 0`),
  ]
);

export const returnStatusEnum = pgEnum('return_status', [
  'requested',
  'approved',
  'rejected',
  'in_transit',
  'received',
  'refunded',
  'closed',
]);

export const returns = pgTable(
  'returns',
  {
    id: primaryId(),
    returnNumber: varchar('return_number', { length: 32 }).notNull(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'restrict' }),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'restrict' }),
    sellerId: uuid('seller_id')
      .notNull()
      .references(() => sellers.id, { onDelete: 'restrict' }),
    status: returnStatusEnum('status').notNull().default('requested'),
    reason: text('reason'),
    refundTotal: money('refund_total'),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('returns_number_uq').on(t.returnNumber),
    index('returns_order_idx').on(t.orderId),
    index('returns_seller_idx').on(t.sellerId, t.status),
  ]
);

export const returnItems = pgTable(
  'return_items',
  {
    id: primaryId(),
    returnId: uuid('return_id')
      .notNull()
      .references(() => returns.id, { onDelete: 'cascade' }),
    orderItemId: uuid('order_item_id')
      .notNull()
      .references(() => orderItems.id, { onDelete: 'restrict' }),
    quantity: integer('quantity').notNull(),
    restocked: integer('restocked').notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('return_items_uq').on(t.returnId, t.orderItemId),
    check('return_items_quantity_positive', sql`${t.quantity} > 0`),
  ]
);

export const ordersRelations = relations(orders, ({ one, many }) => ({
  user: one(users, { fields: [orders.userId], references: [users.id] }),
  items: many(orderItems),
  history: many(orderStatusHistory),
  shipments: many(shipments),
}));

export const orderItemsRelations = relations(orderItems, ({ one }) => ({
  order: one(orders, { fields: [orderItems.orderId], references: [orders.id] }),
  seller: one(sellers, { fields: [orderItems.sellerId], references: [sellers.id] }),
  variant: one(productVariants, {
    fields: [orderItems.variantId],
    references: [productVariants.id],
  }),
}));
