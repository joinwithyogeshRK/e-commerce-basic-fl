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

/**
 * Fulfilment — where a paid order is on its way to the customer.
 *
 * ── Why this is separate from payment status ───────────────────────────────
 * They answer different questions and move independently. An order can be
 * paid and unshipped for a week; it can be delivered and then refunded. The
 * previous model conflated the two inside `order_status`, which is how
 * "confirmed" came to mean both "the money arrived" and "we have not packed
 * it yet".
 *
 * `payment_status` stays exactly as it is — the webhook owns it, and nothing
 * here writes to it.
 *
 * ── Why fulfilment starts at `paid` ────────────────────────────────────────
 * Because that is the event that admits an order to this pipeline. An unpaid
 * order has no fulfilment status at all — the column is null — which is the
 * database enforcing the rule rather than a service remembering to.
 */
export const fulfillmentStatusEnum = pgEnum('fulfillment_status', [
  /** Money cleared. Nobody has picked it yet. */
  'paid',
  /** Being picked and packed. */
  'processing',
  /** Packed and waiting for the courier to be booked. */
  'ready_to_ship',
  /** Handed to the courier; an AWB exists. */
  'shipped',
  'in_transit',
  'out_for_delivery',
  'delivered',
  'cancelled',
  /** Return to origin — the courier could not deliver and is bringing it back. */
  'rto',
  /** Came back to us after delivery. */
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
    /**
     * Contact details, snapshotted.
     *
     * `email` was NOT NULL, which is wrong for a business whose only
     * authentication factor is a phone number: most customers have no email
     * on file, and requiring one would have meant inventing a placeholder.
     * Phone is the primary contact; email is optional and will be used by the
     * future transactional-email phase when a customer supplies one.
     */
    email: varchar('email', { length: 320 }),
    phone: varchar('phone', { length: 32 }),
    status: orderStatusEnum('status').notNull().default('pending'),
    /**
     * Where the parcel is, as distinct from where the money is.
     *
     * Null until the payment webhook admits the order to the fulfilment
     * pipeline. That null IS the rule "an unpaid order never enters
     * shipping" — it is not a service remembering to check.
     */
    fulfillmentStatus: fulfillmentStatusEnum('fulfillment_status'),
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
    /**
     * When the stock held for an unpaid order is released.
     *
     * Mirrors the reservation's own expiry so the expiry job can find orders
     * to cancel without joining reservations, and so the deadline is visible
     * on the order a customer is looking at.
     */
    reservationExpiresAt: timestamp('reservation_expires_at', {
      withTimezone: true,
      mode: 'date',
    }),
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
    // Drives the expiry sweep: only unpaid orders still holding stock.
    index('orders_awaiting_payment_idx')
      .on(t.reservationExpiresAt)
      .where(sql`${t.status} = 'pending' AND ${t.reservationExpiresAt} IS NOT NULL`),
    check('orders_totals_non_negative', sql`${t.grandTotal} >= 0 AND ${t.subtotal} >= 0`),
  ]
);

/**
 * Order line items.
 *
 * Single brand, so a line has no seller: Atlas & Oak fulfils every order.
 * Snapshots of title/sku/price are kept because the catalogue may be edited
 * or archived after purchase and an invoice must not change with it.
 */
export const orderItems = pgTable(
  'order_items',
  {
    id: primaryId(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'restrict' }),
    variantId: uuid('variant_id')
      .notNull()
      .references(() => productVariants.id, { onDelete: 'restrict' }),

    /** Snapshots: the catalog may be edited or archived after purchase. */
    productTitle: varchar('product_title', { length: 300 }).notNull(),
    variantTitle: varchar('variant_title', { length: 200 }),
    sku: varchar('sku', { length: 80 }).notNull(),
    imageUrl: text('image_url'),

    /**
     * The exact option tuple purchased, e.g. `{size: 'M', color: 'Ink'}`.
     *
     * Snapshotted because a variant's options can be edited afterwards, and
     * an invoice must say what was actually bought. `variantTitle` alone is a
     * display string and does not survive a rename.
     */
    variantOptions: jsonb('variant_options').$type<Record<string, string>>().notNull().default({}),

    quantity: integer('quantity').notNull(),
    unitPrice: money('unit_price').notNull(),
    lineSubtotal: money('line_subtotal').notNull(),
    lineDiscount: money('line_discount').notNull(),
    lineTax: money('line_tax').notNull(),
    lineTotal: money('line_total').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index('order_items_order_idx').on(t.orderId),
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
    status: shipmentStatusEnum('status').notNull().default('pending'),
    carrier: varchar('carrier', { length: 120 }),
    trackingNumber: varchar('tracking_number', { length: 128 }),
    shippedAt: timestamp('shipped_at', { withTimezone: true, mode: 'date' }),
    deliveredAt: timestamp('delivered_at', { withTimezone: true, mode: 'date' }),
    ...timestamps,
  },
  (t) => [
    index('shipments_order_idx').on(t.orderId),
    index('shipments_status_idx').on(t.status),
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
    status: returnStatusEnum('status').notNull().default('requested'),
    reason: text('reason'),
    refundTotal: money('refund_total'),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('returns_number_uq').on(t.returnNumber),
    index('returns_order_idx').on(t.orderId),
    index('returns_status_idx').on(t.status),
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
  variant: one(productVariants, {
    fields: [orderItems.variantId],
    references: [productVariants.id],
  }),
}));
