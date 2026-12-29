import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { createdAt, primaryId, timestamps } from '@/core/db/types';
import { users } from '@/modules/identity/schema';
import { fulfillmentStatusEnum, orders } from '@/modules/orders/schema';


/**
 * The manual shipment record for one order.
 *
 * ── Why one row per order and not per parcel ───────────────────────────────
 * Because a split shipment is not a thing this shop does yet, and modelling
 * one costs a join on every read for a case that has never occurred. When an
 * order genuinely ships in two parcels, this gains a `parcel` column and the
 * unique index moves; until then, one row is the truth.
 *
 * ── Why the measurements are nullable ──────────────────────────────────────
 * Because we do not know them. The catalogue records a weight on some
 * variants and nothing on most, and Shiprocket will not accept a shipment
 * without dimensions. Null means "not measured", and the admin screen asks
 * for them rather than inventing a number that decides what a customer is
 * charged for carriage.
 */
export const orderFulfillments = pgTable(
  'order_fulfillments',
  {
    id: primaryId(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),

    /* ---- what the admin copies INTO Shiprocket ---- */
    /** Grams. Null until someone has weighed it. */
    weightGrams: integer('weight_grams'),
    lengthCm: integer('length_cm'),
    widthCm: integer('width_cm'),
    heightCm: integer('height_cm'),

    /* ---- what Shiprocket gives back ---- */
    /** Shiprocket's own order id. Optional — it is their reference, not ours. */
    providerOrderId: varchar('provider_order_id', { length: 64 }),
    /** The airway bill. This is the number a customer can actually track. */
    awbCode: varchar('awb_code', { length: 64 }),
    courierName: varchar('courier_name', { length: 120 }),
    trackingUrl: text('tracking_url'),
    shippedAt: timestamp('shipped_at', { withTimezone: true, mode: 'date' }),
    deliveredAt: timestamp('delivered_at', { withTimezone: true, mode: 'date' }),

    notes: text('notes'),
    updatedBy: uuid('updated_by').references(() => users.id, { onDelete: 'set null' }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('order_fulfillments_order_uq').on(t.orderId),
    // One airway bill belongs to one order. A second row claiming the same
    // AWB means two orders are being tracked as one parcel, and the customer
    // who complains will be told their parcel was delivered to someone else.
    uniqueIndex('order_fulfillments_awb_uq').on(t.awbCode),
    index('order_fulfillments_awb_idx').on(t.awbCode),
    check('order_fulfillments_weight_positive', sql`${t.weightGrams} IS NULL OR ${t.weightGrams} > 0`),
    check(
      'order_fulfillments_dimensions_positive',
      sql`(${t.lengthCm} IS NULL OR ${t.lengthCm} > 0)
        AND (${t.widthCm} IS NULL OR ${t.widthCm} > 0)
        AND (${t.heightCm} IS NULL OR ${t.heightCm} > 0)`
    ),
  ]
);

/**
 * Every fulfilment status change, append-only.
 *
 * Separate from `order_status_history` because that table records the order's
 * own lifecycle and this records the parcel's. Both are audit records and
 * neither is ever updated — a status that turned out to be wrong is corrected
 * by a new row saying so, not by rewriting the old one.
 */
export const fulfillmentEvents = pgTable(
  'fulfillment_events',
  {
    id: primaryId(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    fromStatus: fulfillmentStatusEnum('from_status'),
    toStatus: fulfillmentStatusEnum('to_status').notNull(),
    /** Why. Mandatory on a manual change — an unexplained one is a mistake. */
    note: text('note'),
    actorUserId: uuid('actor_user_id').references(() => users.id, { onDelete: 'set null' }),
    /** Whatever the admin pasted alongside, for diagnosing a dispute later. */
    detail: jsonb('detail').$type<Record<string, unknown>>(),
    createdAt: createdAt(),
  },
  (t) => [index('fulfillment_events_order_idx').on(t.orderId, t.createdAt)]
);
