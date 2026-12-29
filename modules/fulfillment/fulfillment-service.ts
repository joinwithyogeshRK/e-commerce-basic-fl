import { eq } from 'drizzle-orm';
import { getDb, type Executor } from '@/core/db/client';
import { AppError } from '@/core/errors/app-error';
import { log } from '@/core/observability/context';
import { withTransaction } from '@/core/db/transaction';
import type { SessionPrincipal } from '@/core/security/session';
import { recordAudit } from '@/modules/platform/audit-service';
import { orders } from '@/modules/orders/schema';
import { fulfillmentEvents, orderFulfillments } from '@/modules/fulfillment/schema';
import type {
  FulfillmentDetailsInput,
  FulfillmentStatus,
} from '@/modules/fulfillment/validation';

/**
 * Manual fulfilment.
 *
 * The admin creates the shipment in Shiprocket's own dashboard and brings
 * the airway bill back here. There is no API call in this module and no
 * courier credential — which is the point: the previous implementation
 * booked parcels over an API nobody had connected, so the whole path was
 * untestable and unusable.
 *
 * ── The rules this module exists to enforce ────────────────────────────────
 * 1. An unpaid order has no fulfilment status and cannot be given one.
 * 2. A cancelled order cannot be shipped.
 * 3. A status only moves where the ladder allows, so "delivered" cannot
 *    precede "shipped" and nothing moves out of a terminal state.
 * 4. Every change is recorded with who did it and why.
 */

/**
 * Where each status may go next.
 *
 * ── Why RTO and returned are not interchangeable ───────────────────────────
 * RTO is the courier bringing it back because they could not deliver it;
 * `returned` is the customer sending it back after they did. They have
 * different causes, different refund consequences, and reaching one from the
 * other would hide which actually happened.
 */
export const FULFILLMENT_TRANSITIONS: Record<FulfillmentStatus, readonly FulfillmentStatus[]> = {
  paid: ['processing', 'cancelled'],
  processing: ['ready_to_ship', 'cancelled'],
  ready_to_ship: ['shipped', 'cancelled'],
  shipped: ['in_transit', 'out_for_delivery', 'delivered', 'rto'],
  in_transit: ['out_for_delivery', 'delivered', 'rto'],
  out_for_delivery: ['delivered', 'rto', 'in_transit'],
  delivered: ['returned'],
  // Terminal.
  cancelled: [],
  rto: ['returned'],
  returned: [],
};

/** Statuses that mean a parcel is with a courier. */
const IN_FLIGHT: readonly FulfillmentStatus[] = [
  'shipped',
  'in_transit',
  'out_for_delivery',
  'delivered',
  'rto',
];

export function assertFulfillmentTransition(from: FulfillmentStatus, to: FulfillmentStatus): void {
  const allowed = FULFILLMENT_TRANSITIONS[from] ?? [];
  if (!allowed.includes(to)) {
    throw AppError.conflict(`Fulfilment cannot move from ${from} to ${to}.`, {
      from,
      to,
      allowed,
    });
  }
}

/* ------------------------------------------------------------------ *
 *  Entering the pipeline
 * ------------------------------------------------------------------ */

/**
 * Admits a paid order to fulfilment.
 *
 * Called from the payment confirmation, inside its transaction. Idempotent:
 * a webhook that is delivered twice must not produce a second event, and
 * Razorpay retries freely.
 */
export async function beginFulfillment(
  orderId: string,
  exec: Executor = getDb()
): Promise<void> {
  const d = exec as ReturnType<typeof getDb>;

  const [order] = await d
    .select({
      id: orders.id,
      paymentStatus: orders.paymentStatus,
      fulfillmentStatus: orders.fulfillmentStatus,
    })
    .from(orders)
    .where(eq(orders.id, orderId))
    .limit(1);

  if (!order) throw AppError.notFound('order');

  // The one rule that matters most: money first.
  if (order.paymentStatus !== 'paid') {
    throw AppError.conflict('An order enters fulfilment only once it is paid.', {
      paymentStatus: order.paymentStatus,
    });
  }

  // Already admitted. A repeated webhook must change nothing.
  if (order.fulfillmentStatus !== null) return;

  await d.update(orders).set({ fulfillmentStatus: 'paid' }).where(eq(orders.id, orderId));
  await d.insert(fulfillmentEvents).values({
    orderId,
    fromStatus: null,
    toStatus: 'paid',
    note: 'Payment confirmed; order entered fulfilment.',
    actorUserId: null,
  });

  log().info('fulfillment.began', { orderId });
}

/* ------------------------------------------------------------------ *
 *  Moving it along
 * ------------------------------------------------------------------ */

/**
 * Moves an order's fulfilment status.
 *
 * ── Why shipping requires an airway bill ───────────────────────────────────
 * "Shipped" is a claim to the customer that a courier has it. Without an AWB
 * there is nothing to track and no way to prove it, and an order sitting in
 * `shipped` with no number is exactly the state that generates "where is my
 * parcel" with no answer. So the transition is refused until the admin has
 * entered what Shiprocket gave them.
 */
export async function setFulfillmentStatus(
  orderNumber: string,
  toStatus: FulfillmentStatus,
  note: string,
  actor: SessionPrincipal,
  exec?: Executor
): Promise<{ orderNumber: string; status: FulfillmentStatus }> {
  const run = async (tx: Executor) => {
    const d = tx as ReturnType<typeof getDb>;

    const [order] = await d
      .select({
        id: orders.id,
        status: orders.status,
        paymentStatus: orders.paymentStatus,
        fulfillmentStatus: orders.fulfillmentStatus,
      })
      .from(orders)
      .where(eq(orders.orderNumber, orderNumber))
      .for('update')
      .limit(1);

    if (!order) throw AppError.notFound('order');

    if (order.paymentStatus !== 'paid') {
      throw AppError.conflict(
        'This order has not been paid, so it is not in the fulfilment pipeline.',
        { paymentStatus: order.paymentStatus }
      );
    }
    if (order.status === 'cancelled') {
      throw AppError.conflict('A cancelled order cannot be shipped.');
    }
    if (order.fulfillmentStatus === null) {
      throw AppError.conflict('This order has not entered fulfilment yet.');
    }

    const from = order.fulfillmentStatus as FulfillmentStatus;
    assertFulfillmentTransition(from, toStatus);

    if (IN_FLIGHT.includes(toStatus)) {
      const [f] = await d
        .select({ awbCode: orderFulfillments.awbCode, courierName: orderFulfillments.courierName })
        .from(orderFulfillments)
        .where(eq(orderFulfillments.orderId, order.id))
        .limit(1);

      if (!f?.awbCode || !f.courierName) {
        throw AppError.validation(
          'Enter the AWB number and courier from Shiprocket before marking this shipped.'
        );
      }
    }

    const patch: Record<string, unknown> = { fulfillmentStatus: toStatus, updatedAt: new Date() };
    await d.update(orders).set(patch).where(eq(orders.id, order.id));

    // Timestamps belong on the shipment record, and only when they first
    // happen — a correction back and forth must not keep rewriting them.
    if (toStatus === 'shipped' || toStatus === 'delivered') {
      const column = toStatus === 'shipped' ? 'shippedAt' : 'deliveredAt';
      const [existing] = await d
        .select({ shippedAt: orderFulfillments.shippedAt, deliveredAt: orderFulfillments.deliveredAt })
        .from(orderFulfillments)
        .where(eq(orderFulfillments.orderId, order.id))
        .limit(1);
      if (existing && !existing[column as 'shippedAt' | 'deliveredAt']) {
        await d
          .update(orderFulfillments)
          .set({ [column]: new Date(), updatedAt: new Date() })
          .where(eq(orderFulfillments.orderId, order.id));
      }
    }

    await d.insert(fulfillmentEvents).values({
      orderId: order.id,
      fromStatus: from,
      toStatus,
      note,
      actorUserId: actor.userId,
    });

    await recordAudit(
      {
        actor,
        action: 'fulfillment.status_changed',
        resourceType: 'order',
        resourceId: order.id,
        changes: { from, to: toStatus, note },
      },
      d
    );

    log().info('fulfillment.status_changed', { orderNumber, from, to: toStatus });
    return { orderNumber, status: toStatus };
  };

  return exec ? run(exec) : withTransaction(run, { name: 'fulfillment.setStatus' });
}

/* ------------------------------------------------------------------ *
 *  The shipment record
 * ------------------------------------------------------------------ */

/**
 * Saves what Shiprocket gave back, and what we measured.
 *
 * ── Why an AWB and a courier must arrive together ──────────────────────────
 * An airway bill with no courier cannot be tracked by anyone — not the
 * customer, not support. Half the pair is worse than neither, because it
 * looks like the shipment is recorded.
 */
export async function saveFulfillmentDetails(
  orderNumber: string,
  input: FulfillmentDetailsInput,
  actor: SessionPrincipal,
  exec?: Executor
) {
  const run = async (tx: Executor) => {
    const d = tx as ReturnType<typeof getDb>;

    const [order] = await d
      .select({
        id: orders.id,
        status: orders.status,
        paymentStatus: orders.paymentStatus,
        fulfillmentStatus: orders.fulfillmentStatus,
      })
      .from(orders)
      .where(eq(orders.orderNumber, orderNumber))
      .for('update')
      .limit(1);

    if (!order) throw AppError.notFound('order');
    if (order.paymentStatus !== 'paid') {
      throw AppError.conflict('Shipment details belong to a paid order.');
    }
    if (order.status === 'cancelled') {
      throw AppError.conflict('A cancelled order cannot be shipped.');
    }

    const [existing] = await d
      .select()
      .from(orderFulfillments)
      .where(eq(orderFulfillments.orderId, order.id))
      .limit(1);

    const awb = input.awbCode ?? existing?.awbCode ?? null;
    const courier = input.courierName ?? existing?.courierName ?? null;
    if ((awb && !courier) || (courier && !awb)) {
      throw AppError.validation(
        'An AWB number and a courier name go together — one without the other cannot be tracked.'
      );
    }

    const values = {
      providerOrderId: input.providerOrderId ?? existing?.providerOrderId ?? null,
      awbCode: awb,
      courierName: courier,
      trackingUrl: input.trackingUrl ?? existing?.trackingUrl ?? null,
      shippedAt: input.shippedAt ? new Date(input.shippedAt) : (existing?.shippedAt ?? null),
      weightGrams: input.weightGrams ?? existing?.weightGrams ?? null,
      lengthCm: input.lengthCm ?? existing?.lengthCm ?? null,
      widthCm: input.widthCm ?? existing?.widthCm ?? null,
      heightCm: input.heightCm ?? existing?.heightCm ?? null,
      notes: input.notes ?? existing?.notes ?? null,
      updatedBy: actor.userId,
      updatedAt: new Date(),
    };

    if (existing) {
      await d.update(orderFulfillments).set(values).where(eq(orderFulfillments.orderId, order.id));
    } else {
      await d.insert(orderFulfillments).values({ orderId: order.id, ...values });
    }

    await recordAudit(
      {
        actor,
        action: 'fulfillment.details_saved',
        resourceType: 'order',
        resourceId: order.id,
        changes: { before: existing ?? null, after: values },
      },
      d
    );

    log().info('fulfillment.details_saved', { orderNumber, awb: Boolean(awb) });
    return readFulfillment(orderNumber, d);
  };

  return exec ? run(exec) : withTransaction(run, { name: 'fulfillment.saveDetails' });
}

/** The shipment record and its history, for one order. */
export async function readFulfillment(orderNumber: string, exec: Executor = getDb()) {
  const d = exec as ReturnType<typeof getDb>;

  const [order] = await d
    .select({ id: orders.id, fulfillmentStatus: orders.fulfillmentStatus })
    .from(orders)
    .where(eq(orders.orderNumber, orderNumber))
    .limit(1);
  if (!order) return null;

  const [record] = await d
    .select()
    .from(orderFulfillments)
    .where(eq(orderFulfillments.orderId, order.id))
    .limit(1);

  const events = await d
    .select({
      fromStatus: fulfillmentEvents.fromStatus,
      toStatus: fulfillmentEvents.toStatus,
      note: fulfillmentEvents.note,
      at: fulfillmentEvents.createdAt,
    })
    .from(fulfillmentEvents)
    .where(eq(fulfillmentEvents.orderId, order.id))
    .orderBy(fulfillmentEvents.createdAt);

  return {
    status: order.fulfillmentStatus as FulfillmentStatus | null,
    shipment: record ?? null,
    events,
    nextStatuses: order.fulfillmentStatus
      ? FULFILLMENT_TRANSITIONS[order.fulfillmentStatus as FulfillmentStatus]
      : [],
  };
}
