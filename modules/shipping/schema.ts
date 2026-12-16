import { index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core';
import { createdAt, primaryId, timestamps } from '@/core/db/types';
import { shipments } from '@/modules/orders/schema';

/**
 * Courier-side state for a shipment.
 *
 * `shipments` already describes what is being sent and where it has got to;
 * this is the other half — what the courier aggregator calls it. Kept in its
 * own table rather than widening `shipments` because it is provider-shaped:
 * ids, AWB numbers and label URLs mean nothing without Shiprocket, and an
 * order shipped by hand has none of them.
 */
export const shipmentDispatches = pgTable(
  'shipment_dispatches',
  {
    id: primaryId(),
    shipmentId: uuid('shipment_id')
      .notNull()
      .references(() => shipments.id, { onDelete: 'cascade' }),
    /** `shiprocket` today. Named so a second aggregator does not need a migration. */
    provider: varchar('provider', { length: 32 }).notNull(),
    /** Shiprocket's own order id, returned by /orders/create/adhoc. */
    providerOrderId: varchar('provider_order_id', { length: 64 }),
    /** Shiprocket's shipment id — what AWB assignment and pickup are keyed on. */
    providerShipmentId: varchar('provider_shipment_id', { length: 64 }),
    /** The courier's airway bill. The number a customer can actually track. */
    awbCode: varchar('awb_code', { length: 64 }),
    courierName: varchar('courier_name', { length: 120 }),
    courierCompanyId: integer('courier_company_id'),
    labelUrl: text('label_url'),
    manifestUrl: text('manifest_url'),
    pickupScheduledAt: timestamp('pickup_scheduled_at', { withTimezone: true, mode: 'date' }),
    lastSyncedAt: timestamp('last_synced_at', { withTimezone: true, mode: 'date' }),
    /** Last raw provider response, for diagnosing a delivery dispute. */
    providerPayload: jsonb('provider_payload').$type<Record<string, unknown>>(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('shipment_dispatches_shipment_uq').on(t.shipmentId),
    // One AWB belongs to one shipment. A second row claiming the same airway
    // bill means two parcels are being tracked as one.
    uniqueIndex('shipment_dispatches_awb_uq').on(t.provider, t.awbCode),
    index('shipment_dispatches_provider_shipment_idx').on(t.provider, t.providerShipmentId),
  ]
);

/**
 * Courier scan history.
 *
 * Append-only. Webhook deliveries repeat and arrive out of order, so the
 * unique index is what makes replay harmless — the same scan at the same
 * moment is one row however many times it is delivered.
 */
export const shipmentEvents = pgTable(
  'shipment_events',
  {
    id: primaryId(),
    shipmentId: uuid('shipment_id')
      .notNull()
      .references(() => shipments.id, { onDelete: 'cascade' }),
    /** The courier's own wording, not ours — "Out for delivery", "RTO Initiated". */
    status: varchar('status', { length: 120 }).notNull(),
    description: text('description'),
    location: varchar('location', { length: 180 }),
    occurredAt: timestamp('occurred_at', { withTimezone: true, mode: 'date' }).notNull(),
    raw: jsonb('raw').$type<Record<string, unknown>>(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('shipment_events_dedupe_uq').on(t.shipmentId, t.status, t.occurredAt),
    index('shipment_events_shipment_idx').on(t.shipmentId, t.occurredAt),
  ]
);
