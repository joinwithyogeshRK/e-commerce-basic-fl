import { timingSafeEqual } from 'node:crypto';
import { and, desc, eq } from 'drizzle-orm';
import { getDb } from '@/core/db/client';
import { withTransaction } from '@/core/db/transaction';
import { AppError } from '@/core/errors/app-error';
import { log } from '@/core/observability/context';
import { minor, toNumericString, type Minor } from '@/core/money';
import { recordAudit } from '@/modules/platform/audit-service';
import { orders, orderItems, shipments } from '@/modules/orders/schema';
import { shipmentDispatches, shipmentEvents } from './schema';
import {
  assignAwb,
  createShiprocketOrder,
  getCourierQuotes,
  requireShiprocketConfig,
  schedulePickup,
  trackByAwb,
  type CourierQuote,
  type ShiprocketConfig,
} from './shiprocket';

const PROVIDER = 'shiprocket';

/**
 * Delivery, as the rest of the application sees it.
 *
 * Three rules shape everything here.
 *
 * **A rate is quoted, never invented.** `quoteDelivery` returns what a real
 * courier says it will charge for a real parcel to a real postcode, or it
 * returns nothing. There is no fallback figure, because a fallback figure is
 * a number a customer gets charged that nobody agreed to — the same reason
 * `checkout-config.ts` refuses to default shipping to zero.
 *
 * **Booking is idempotent by the order.** One order gets one dispatch row,
 * enforced by a unique index rather than by remembering to check. Clicking
 * "ship" twice does not put two parcels on a van.
 *
 * **Scans are append-only and deduped in the database.** Courier webhooks
 * repeat and arrive out of order; the unique index on
 * (shipment, status, occurred_at) is what makes that harmless.
 */

/* ------------------------------------------------------------------ *
 *  Parcel shape
 * ------------------------------------------------------------------ */

/**
 * What one garment weighs and measures, for a rate quote.
 *
 * A placeholder, and deliberately a conservative one. Real values belong on
 * the variant — a hoodie and a pair of socks are not the same parcel — and
 * until someone measures them, over-estimating is the safe direction: the
 * courier bills on the greater of actual and volumetric weight, so guessing
 * low means the business absorbs the difference on every order.
 *
 * `PARCEL_DEFAULTS` is exported so the admin can show what is being assumed
 * rather than leaving it buried.
 */
export const PARCEL_DEFAULTS = {
  perItemKg: 0.4,
  /** A folded-garment mailer. */
  lengthCm: 30,
  breadthCm: 24,
  heightCm: 6,
  /** Grows with the stack, not the footprint. */
  heightPerExtraItemCm: 3,
} as const;

export function estimateParcel(itemCount: number): {
  weightKg: number;
  lengthCm: number;
  breadthCm: number;
  heightCm: number;
} {
  const items = Math.max(itemCount, 1);
  return {
    weightKg: Number((PARCEL_DEFAULTS.perItemKg * items).toFixed(2)),
    lengthCm: PARCEL_DEFAULTS.lengthCm,
    breadthCm: PARCEL_DEFAULTS.breadthCm,
    heightCm: PARCEL_DEFAULTS.heightCm + PARCEL_DEFAULTS.heightPerExtraItemCm * (items - 1),
  };
}

/* ------------------------------------------------------------------ *
 *  Rates
 * ------------------------------------------------------------------ */

export type DeliveryOption = {
  courierCompanyId: number;
  courierName: string;
  amount: Minor;
  estimatedDays: string | null;
};

/**
 * Rupees to paise, without floating point reaching the stored value.
 *
 * Shiprocket quotes `rate` as a JSON number — 78.5, sometimes 78.499999. It
 * is rounded to the paise here, once, and is a `Minor` integer everywhere
 * after that.
 */
function rupeesToMinor(rate: number): Minor {
  return minor(Math.round(rate * 100));
}

/**
 * What delivery to this postcode would cost, cheapest first.
 *
 * Returns an empty list when no courier serves the postcode. That is an
 * answer, not a failure — the caller shows "we cannot deliver there" rather
 * than a price.
 */
export async function quoteDelivery(
  params: { postcode: string; itemCount: number; cod?: boolean },
  env: NodeJS.ProcessEnv = process.env
): Promise<DeliveryOption[]> {
  const config = requireShiprocketConfig(env);
  const parcel = estimateParcel(params.itemCount);

  const quotes = await getCourierQuotes(
    { deliveryPostcode: params.postcode, weightKg: parcel.weightKg, cod: params.cod ?? false },
    config
  );

  return quotes
    .map((q: CourierQuote) => ({
      courierCompanyId: q.courierCompanyId,
      courierName: q.courierName,
      amount: rupeesToMinor(q.rate),
      estimatedDays: q.estimatedDays,
    }))
    .sort((a, b) => a.amount - b.amount);
}

/**
 * The single rate checkout should charge: the cheapest serviceable courier.
 *
 * Null when nothing serves the postcode, which checkout must surface rather
 * than paper over.
 */
export async function cheapestDelivery(
  params: { postcode: string; itemCount: number },
  env: NodeJS.ProcessEnv = process.env
): Promise<DeliveryOption | null> {
  const options = await quoteDelivery(params, env);
  return options[0] ?? null;
}

/* ------------------------------------------------------------------ *
 *  Booking
 * ------------------------------------------------------------------ */

type AddressSnapshot = {
  fullName?: string;
  phone?: string;
  line1?: string;
  line2?: string;
  city?: string;
  state?: string;
  postalCode?: string;
  countryCode?: string;
};

/** Shiprocket wants a first and last name; our form collects one field. */
function splitName(full: string): { first: string; last: string } {
  const parts = full.trim().split(/\s+/);
  if (parts.length === 1) return { first: parts[0] || 'Customer', last: '.' };
  return { first: parts.slice(0, -1).join(' '), last: parts[parts.length - 1] };
}

export type BookedShipment = {
  shipmentId: string;
  providerOrderId: string;
  providerShipmentId: string;
  awbCode: string | null;
  courierName: string | null;
};

/**
 * Hands one paid order to the courier.
 *
 * Refuses an unpaid order. Shipping goods that have not been paid for is a
 * decision for a human with a reason, not something a "ship it" button should
 * do quietly — and the one case where it is legitimate, cash on delivery, is
 * not a payment method this store offers yet.
 *
 * The local rows are written in a transaction before the provider is called,
 * and the provider ids are written back after. If Shiprocket fails, the
 * transaction has already committed a `pending` shipment with no dispatch
 * row — which is the honest state, and is what the retry path looks for.
 */
export async function bookShipment(
  params: { orderNumber: string; actorUserId?: string | null; courierCompanyId?: number },
  env: NodeJS.ProcessEnv = process.env
): Promise<BookedShipment> {
  const config = requireShiprocketConfig(env);
  const db = getDb();

  const [order] = await db.select().from(orders).where(eq(orders.orderNumber, params.orderNumber)).limit(1);
  if (!order) throw AppError.notFound('Order');

  if (order.paymentStatus !== 'paid') {
    throw AppError.conflict('That order has not been paid for yet.');
  }
  if (order.status === 'cancelled') {
    throw AppError.conflict('That order was cancelled.');
  }

  // One dispatch per order, found through the shipment it belongs to.
  const existing = await db
    .select({ dispatch: shipmentDispatches, shipment: shipments })
    .from(shipmentDispatches)
    .innerJoin(shipments, eq(shipments.id, shipmentDispatches.shipmentId))
    .where(eq(shipments.orderId, order.id))
    .limit(1);

  if (existing.length > 0) {
    const row = existing[0];
    return {
      shipmentId: row.shipment.id,
      providerOrderId: row.dispatch.providerOrderId ?? '',
      providerShipmentId: row.dispatch.providerShipmentId ?? '',
      awbCode: row.dispatch.awbCode,
      courierName: row.dispatch.courierName,
    };
  }

  const items = await db.select().from(orderItems).where(eq(orderItems.orderId, order.id));
  if (items.length === 0) throw AppError.conflict('That order has no items to ship.');

  const address = (order.shippingAddress ?? {}) as AddressSnapshot;
  const missing = (['fullName', 'phone', 'line1', 'city', 'state', 'postalCode'] as const).filter(
    (k) => !address[k]
  );
  if (missing.length > 0) {
    throw AppError.validation('That order has no deliverable address.', { missing });
  }

  const itemCount = items.reduce((n, i) => n + i.quantity, 0);
  const parcel = estimateParcel(itemCount);
  const { first, last } = splitName(address.fullName!);

  // Local rows first: a shipment the courier knows about but we do not is
  // worse than one we know about and they do not.
  const shipmentId = await withTransaction(async (tx) => {
    const [row] = await tx
      .insert(shipments)
      .values({ orderId: order.id, status: 'pending', carrier: null })
      .returning({ id: shipments.id });
    return row.id;
  });

  const created = await createShiprocketOrder(
    {
      orderNumber: order.orderNumber,
      orderDate: (order.placedAt ?? order.createdAt).toISOString().slice(0, 16).replace('T', ' '),
      customerName: first,
      customerLastName: last,
      address: address.line1!,
      addressLine2: address.line2 ?? '',
      city: address.city!,
      state: address.state!,
      pincode: address.postalCode!,
      country: address.countryCode === 'IN' ? 'India' : (address.countryCode ?? 'India'),
      // Shiprocket requires an email. The store authenticates by phone, so
      // most customers have none; a per-order alias keeps their courier
      // notifications separate without inventing a personal address.
      email: `orders+${order.orderNumber.toLowerCase()}@atlasco.invalid`,
      phone: address.phone!,
      items: items.map((i) => ({
        name: i.productTitle,
        sku: i.sku,
        units: i.quantity,
        sellingPrice: Number(toNumericString(i.unitPrice)),
      })),
      subTotal: Number(toNumericString(order.subtotal)),
      // The only method this store supports. COD would need its own flow in
      // checkout and its own reconciliation; claiming it here would be a lie
      // to the courier about how the parcel is paid for.
      paymentMethod: 'Prepaid',
      weightKg: parcel.weightKg,
      lengthCm: parcel.lengthCm,
      breadthCm: parcel.breadthCm,
      heightCm: parcel.heightCm,
    },
    config
  );

  await db.insert(shipmentDispatches).values({
    shipmentId,
    provider: PROVIDER,
    providerOrderId: created.providerOrderId,
    providerShipmentId: created.providerShipmentId,
  });

  log().info('shipping.booked', {
    orderNumber: order.orderNumber,
    providerShipmentId: created.providerShipmentId,
  });

  // AWB assignment is a separate call and can fail on its own (no courier
  // serves the pin, the account is out of balance). The parcel is already
  // booked by then, so a failure here is reported without unwinding it.
  let awb: { awbCode: string; courierName: string; courierCompanyId: number | null } | null = null;
  try {
    awb = await assignAwb(
      { providerShipmentId: created.providerShipmentId, courierCompanyId: params.courierCompanyId },
      config
    );
    await db
      .update(shipmentDispatches)
      .set({
        awbCode: awb.awbCode,
        courierName: awb.courierName,
        courierCompanyId: awb.courierCompanyId,
        updatedAt: new Date(),
      })
      .where(eq(shipmentDispatches.shipmentId, shipmentId));

    await db
      .update(shipments)
      .set({ carrier: awb.courierName, trackingNumber: awb.awbCode, updatedAt: new Date() })
      .where(eq(shipments.id, shipmentId));
  } catch (error) {
    log().warn('shipping.awb_deferred', {
      orderNumber: order.orderNumber,
      reason: error instanceof Error ? error.message : String(error),
    });
  }

  await recordAudit({
    action: 'shipping.booked',
    resourceType: 'order',
    resourceId: order.id,
    changes: {
      provider: PROVIDER,
      providerShipmentId: created.providerShipmentId,
      awb: awb?.awbCode ?? null,
      courier: awb?.courierName ?? null,
    },
    actorUserId: params.actorUserId ?? null,
  });

  return {
    shipmentId,
    providerOrderId: created.providerOrderId,
    providerShipmentId: created.providerShipmentId,
    awbCode: awb?.awbCode ?? null,
    courierName: awb?.courierName ?? null,
  };
}

/** Asks the courier to collect a parcel that is already booked. */
export async function requestPickup(
  params: { orderNumber: string; actorUserId?: string | null },
  env: NodeJS.ProcessEnv = process.env
): Promise<{ scheduledFor: string | null }> {
  const config = requireShiprocketConfig(env);
  const db = getDb();

  const [row] = await db
    .select({ dispatch: shipmentDispatches, shipmentId: shipments.id })
    .from(shipmentDispatches)
    .innerJoin(shipments, eq(shipments.id, shipmentDispatches.shipmentId))
    .innerJoin(orders, eq(orders.id, shipments.orderId))
    .where(eq(orders.orderNumber, params.orderNumber))
    .limit(1);

  if (!row?.dispatch.providerShipmentId) {
    throw AppError.conflict('That order has not been booked with the courier yet.');
  }

  const result = await schedulePickup(
    { providerShipmentId: row.dispatch.providerShipmentId },
    config
  );

  await db
    .update(shipmentDispatches)
    .set({ pickupScheduledAt: new Date(), updatedAt: new Date() })
    .where(eq(shipmentDispatches.shipmentId, row.shipmentId));

  await recordAudit({
    action: 'shipping.pickup_requested',
    resourceType: 'order',
    resourceId: row.shipmentId,
    changes: { scheduledFor: result.scheduledFor },
    actorUserId: params.actorUserId ?? null,
  });

  return result;
}

/* ------------------------------------------------------------------ *
 *  Tracking
 * ------------------------------------------------------------------ */

/**
 * Maps a courier's wording onto our own shipment status.
 *
 * Deliberately conservative: anything unrecognised leaves the status alone
 * rather than guessing. A courier inventing a new scan description must not
 * be able to move an order to `delivered`.
 */
export function mapCourierStatus(raw: string): 'dispatched' | 'in_transit' | 'delivered' | 'failed' | 'returned' | null {
  const s = raw.toLowerCase();

  // Order matters, and this is the trap: "Undelivered" contains "delivered".
  // Matching the happy case first marked failed parcels as delivered, which
  // closes the order and stops anyone chasing it.
  if (s.includes('undelivered') || s.includes('cancelled') || s.includes('lost')) return 'failed';
  if (s.includes('rto') || s.includes('return')) return 'returned';
  if (s.includes('delivered')) return 'delivered';
  if (s.includes('out for delivery') || s.includes('in transit') || s.includes('shipped')) {
    return 'in_transit';
  }
  if (s.includes('pickup') || s.includes('picked') || s.includes('manifest')) return 'dispatched';
  return null;
}

/**
 * Records courier scans against a shipment and advances its status.
 *
 * Inserts are `onConflictDoNothing` against the dedupe index, so a redelivered
 * webhook and a polled refresh converge on the same rows. Returns how many
 * scans were genuinely new, which is what tells a caller whether anything
 * actually moved.
 */
export async function recordScans(
  shipmentId: string,
  currentStatus: string | null,
  scans: { status: string; description: string | null; location: string | null; occurredAt: string }[]
): Promise<{ inserted: number; status: string | null }> {
  const db = getDb();
  let inserted = 0;

  for (const scan of scans) {
    const occurredAt = new Date(scan.occurredAt);
    if (Number.isNaN(occurredAt.getTime())) continue;

    const rows = await db
      .insert(shipmentEvents)
      .values({
        shipmentId,
        status: scan.status.slice(0, 120),
        description: scan.description,
        location: scan.location?.slice(0, 180) ?? null,
        occurredAt,
        raw: scan as unknown as Record<string, unknown>,
      })
      .onConflictDoNothing()
      .returning({ id: shipmentEvents.id });
    inserted += rows.length;
  }

  const mapped = currentStatus ? mapCourierStatus(currentStatus) : null;
  if (mapped) {
    await db
      .update(shipments)
      .set({
        status: mapped,
        ...(mapped === 'delivered' ? { deliveredAt: new Date() } : {}),
        ...(mapped === 'dispatched' || mapped === 'in_transit' ? { shippedAt: new Date() } : {}),
        updatedAt: new Date(),
      })
      .where(eq(shipments.id, shipmentId));
  }

  await db
    .update(shipmentDispatches)
    .set({ lastSyncedAt: new Date(), updatedAt: new Date() })
    .where(eq(shipmentDispatches.shipmentId, shipmentId));

  return { inserted, status: mapped };
}

/** Pulls the latest scans from the courier for one order. */
export async function refreshTracking(
  orderNumber: string,
  env: NodeJS.ProcessEnv = process.env
): Promise<{ inserted: number; status: string | null; awbCode: string | null }> {
  const config = requireShiprocketConfig(env);
  const db = getDb();

  const [row] = await db
    .select({ dispatch: shipmentDispatches, shipmentId: shipments.id })
    .from(shipmentDispatches)
    .innerJoin(shipments, eq(shipments.id, shipmentDispatches.shipmentId))
    .innerJoin(orders, eq(orders.id, shipments.orderId))
    .where(eq(orders.orderNumber, orderNumber))
    .limit(1);

  if (!row?.dispatch.awbCode) {
    return { inserted: 0, status: null, awbCode: null };
  }

  const tracking = await trackByAwb(row.dispatch.awbCode, config);
  const result = await recordScans(row.shipmentId, tracking.currentStatus, tracking.scans);
  return { ...result, awbCode: row.dispatch.awbCode };
}

/** The scan history a customer sees, oldest first. */
export async function getTracking(orderNumber: string, userId?: string) {
  const db = getDb();

  const where = userId
    ? and(eq(orders.orderNumber, orderNumber), eq(orders.userId, userId))
    : eq(orders.orderNumber, orderNumber);

  const [row] = await db
    .select({ dispatch: shipmentDispatches, shipment: shipments })
    .from(shipments)
    .innerJoin(orders, eq(orders.id, shipments.orderId))
    .leftJoin(shipmentDispatches, eq(shipmentDispatches.shipmentId, shipments.id))
    .where(where)
    .limit(1);

  if (!row) return null;

  const events = await db
    .select()
    .from(shipmentEvents)
    .where(eq(shipmentEvents.shipmentId, row.shipment.id))
    .orderBy(shipmentEvents.occurredAt);

  return {
    status: row.shipment.status,
    carrier: row.shipment.carrier,
    trackingNumber: row.shipment.trackingNumber,
    shippedAt: row.shipment.shippedAt,
    deliveredAt: row.shipment.deliveredAt,
    courierName: row.dispatch?.courierName ?? null,
    events: events.map((e) => ({
      status: e.status,
      description: e.description,
      location: e.location,
      occurredAt: e.occurredAt,
    })),
  };
}

/* ------------------------------------------------------------------ *
 *  Webhook
 * ------------------------------------------------------------------ */

type ShiprocketWebhookBody = {
  awb?: string;
  current_status?: string;
  order_id?: string;
  scans?: { date?: string; activity?: string; location?: string; status?: string }[];
};

/**
 * Handles a Shiprocket status push.
 *
 * Shiprocket authenticates its webhook with a shared secret echoed in
 * `x-api-key`, configured in their dashboard. That is the whole of the
 * authentication, so it is compared in constant time and nothing else about
 * the request is trusted — in particular the AWB in the body is looked up
 * rather than used to address a row directly.
 */
export async function handleShiprocketWebhook(
  rawBody: string,
  apiKey: string | null,
  env: NodeJS.ProcessEnv = process.env
): Promise<{ handled: boolean; reason?: string; inserted?: number }> {
  const config: ShiprocketConfig = requireShiprocketConfig(env);

  if (!apiKey || !timingSafeEqualString(apiKey, config.webhookToken)) {
    log().warn('shipping.webhook_rejected');
    throw AppError.validation('Invalid signature.');
  }

  let body: ShiprocketWebhookBody;
  try {
    body = JSON.parse(rawBody) as ShiprocketWebhookBody;
  } catch {
    throw AppError.validation('Malformed webhook body.');
  }

  const awb = body.awb?.trim();
  if (!awb) return { handled: false, reason: 'no awb in payload' };

  const db = getDb();
  const [row] = await db
    .select({ shipmentId: shipmentDispatches.shipmentId })
    .from(shipmentDispatches)
    .where(and(eq(shipmentDispatches.provider, PROVIDER), eq(shipmentDispatches.awbCode, awb)))
    .limit(1);

  if (!row) {
    // A signed push for a parcel we never booked. Worth seeing: it means two
    // environments share a webhook URL, or the token has been reused.
    log().warn('shipping.webhook_unknown_awb', { awb });
    return { handled: false, reason: 'unknown awb' };
  }

  const scans = (body.scans ?? [])
    .filter((s) => s.date)
    .map((s) => ({
      status: (s.status ?? s.activity ?? body.current_status ?? 'Update').trim(),
      description: s.activity?.trim() ?? null,
      location: s.location?.trim() ?? null,
      occurredAt: s.date!,
    }));

  const result = await recordScans(row.shipmentId, body.current_status ?? null, scans);
  log().info('shipping.webhook_recorded', { awb, inserted: result.inserted, status: result.status });

  return { handled: true, reason: body.current_status ?? 'update', inserted: result.inserted };
}

/**
 * Constant-time string comparison.
 *
 * The lengths are compared first and a mismatch returns false rather than
 * raising, because `timingSafeEqual` throws on unequal buffers — and a token
 * of the wrong length is simply not the token.
 */
function timingSafeEqualString(a: string, b: string): boolean {
  const left = Buffer.from(a, 'utf8');
  const right = Buffer.from(b, 'utf8');
  if (left.length === 0 || left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

/** Most recent dispatch rows, for the admin. */
export async function listDispatches(limit = 50) {
  return getDb()
    .select({
      orderNumber: orders.orderNumber,
      status: shipments.status,
      carrier: shipments.carrier,
      awbCode: shipmentDispatches.awbCode,
      courierName: shipmentDispatches.courierName,
      pickupScheduledAt: shipmentDispatches.pickupScheduledAt,
      lastSyncedAt: shipmentDispatches.lastSyncedAt,
      createdAt: shipmentDispatches.createdAt,
    })
    .from(shipmentDispatches)
    .innerJoin(shipments, eq(shipments.id, shipmentDispatches.shipmentId))
    .innerJoin(orders, eq(orders.id, shipments.orderId))
    .orderBy(desc(shipmentDispatches.createdAt))
    .limit(limit);
}
