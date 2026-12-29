import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { getDb } from '@/core/db/client';
import { orders } from '@/modules/orders/schema';
import { fulfillmentEvents, orderFulfillments } from '@/modules/fulfillment/schema';
import { checkout } from '@/modules/orders/checkout-service';
import { cancelOrder, confirmOrderPayment } from '@/modules/orders/order-service';
import {
  FULFILLMENT_TRANSITIONS,
  assertFulfillmentTransition,
  beginFulfillment,
  readFulfillment,
  saveFulfillmentDetails,
  setFulfillmentStatus,
} from '@/modules/fulfillment/fulfillment-service';
import {
  configuredCheckout,
  createCheckoutFixture,
  principalWith,
  teardown,
} from '../helpers/db';
import { PERMISSIONS } from '@/core/security/rbac';

/**
 * Manual Shiprocket fulfilment.
 *
 * The invariants these tests exist to hold:
 *   - an unpaid order never enters the shipping workflow
 *   - a cancelled order is never shipped
 *   - nothing is marked shipped without an airway bill
 *   - a repeated payment webhook does not produce a second order or event
 *   - payment status and fulfilment status move independently
 */

let actor: Awaited<ReturnType<typeof principalWith>>;

/**
 * A principal backed by a real user row.
 *
 * `principalWith` invents a userId, which is fine for permission checks and
 * not fine here: `fulfillment_events.actor_user_id` is a foreign key, by
 * design — an audit row naming a user who does not exist is not an audit
 * row. So the test creates the user it claims to be.
 */
beforeEach(async () => {
  const base = await principalWith([PERMISSIONS.ORDER_WRITE_ANY, PERMISSIONS.ORDER_READ_ANY]);
  const { users } = await import('@/modules/identity/schema');
  const [user] = await getDb()
    .insert(users)
    .values({ email: `fulfil-${randomUUID().slice(0, 8)}@test.local`, status: 'active' })
    .returning({ id: users.id });
  actor = { ...base, userId: user.id };
});

afterAll(async () => {
  await teardown();
});

/** A placed, unpaid order. */
async function placedOrder(quantity = 1) {
  return configuredCheckout(async () => {
    const f = await createCheckoutFixture({ quantity, price: '100.00', stock: 10 });
    const { order } = await checkout(f.userId, { addressId: f.addressId }, `op-${randomUUID()}`);
    return { order, fixture: f };
  });
}

/** A paid order, admitted to fulfilment the way the webhook does it. */
async function paidOrder(quantity = 1) {
  const placed = await placedOrder(quantity);
  await confirmOrderPayment(placed.order.orderId);
  return placed;
}

describe('an unpaid order never enters the shipping workflow', () => {
  it('has no fulfilment status at all', async () => {
    const { order } = await placedOrder();
    const [row] = await getDb()
      .select({ f: orders.fulfillmentStatus, p: orders.paymentStatus })
      .from(orders)
      .where(eq(orders.id, order.orderId));

    expect(row.p).toBe('unpaid');
    // Null IS the rule. Not a service remembering to check.
    expect(row.f).toBeNull();
  });

  it('refuses to be admitted', async () => {
    const { order } = await placedOrder();
    await expect(beginFulfillment(order.orderId)).rejects.toThrow(/only once it is paid/i);
  });

  it('refuses a status change', async () => {
    const { order } = await placedOrder();
    await expect(
      setFulfillmentStatus(order.orderNumber, 'processing', 'trying it on', actor)
    ).rejects.toThrow(/has not been paid/i);
  });

  it('refuses shipment details', async () => {
    const { order } = await placedOrder();
    await expect(
      saveFulfillmentDetails(order.orderNumber, { weightGrams: 500 }, actor)
    ).rejects.toThrow(/paid order/i);
  });
});

describe('payment admits an order to fulfilment', () => {
  it('sets it to paid and records why', async () => {
    const { order } = await paidOrder();
    const f = await readFulfillment(order.orderNumber);

    expect(f?.status).toBe('paid');
    expect(f?.events).toHaveLength(1);
    expect(f?.events[0]).toMatchObject({ fromStatus: null, toStatus: 'paid' });
  });

  /**
   * Razorpay retries webhooks freely. A second delivery must not produce a
   * second order, a second event, or reset a shipment already in progress.
   */
  it('is idempotent under a repeated webhook', async () => {
    const { order } = await paidOrder();
    await confirmOrderPayment(order.orderId);
    await confirmOrderPayment(order.orderId);

    const events = await getDb()
      .select()
      .from(fulfillmentEvents)
      .where(eq(fulfillmentEvents.orderId, order.orderId));
    expect(events).toHaveLength(1);
  });

  it('does not rewind an order already moved along', async () => {
    const { order } = await paidOrder();
    await setFulfillmentStatus(order.orderNumber, 'processing', 'picking', actor);
    await confirmOrderPayment(order.orderId);

    expect((await readFulfillment(order.orderNumber))?.status).toBe('processing');
  });
});

describe('the status ladder', () => {
  it('walks paid → processing → ready_to_ship', async () => {
    const { order } = await paidOrder();
    await setFulfillmentStatus(order.orderNumber, 'processing', 'picking', actor);
    await setFulfillmentStatus(order.orderNumber, 'ready_to_ship', 'packed', actor);
    expect((await readFulfillment(order.orderNumber))?.status).toBe('ready_to_ship');
  });

  it('refuses a jump that skips the middle', async () => {
    const { order } = await paidOrder();
    await expect(
      setFulfillmentStatus(order.orderNumber, 'delivered', 'wishful', actor)
    ).rejects.toThrow(/cannot move from paid to delivered/i);
  });

  it('refuses to move out of a terminal state', () => {
    expect(FULFILLMENT_TRANSITIONS.cancelled).toHaveLength(0);
    expect(FULFILLMENT_TRANSITIONS.returned).toHaveLength(0);
    expect(() => assertFulfillmentTransition('cancelled', 'processing')).toThrow();
  });

  /** RTO and returned have different causes and different refund meaning. */
  it('does not treat RTO and returned as interchangeable', () => {
    expect(FULFILLMENT_TRANSITIONS.rto).toContain('returned');
    expect(FULFILLMENT_TRANSITIONS.returned).not.toContain('rto');
  });

  it('records every change with its reason', async () => {
    const { order } = await paidOrder();
    await setFulfillmentStatus(order.orderNumber, 'processing', 'picked by Asha', actor);
    const f = await readFulfillment(order.orderNumber);

    expect(f?.events.map((e) => e.toStatus)).toEqual(['paid', 'processing']);
    expect(f?.events[1].note).toBe('picked by Asha');
  });
});

describe('nothing ships without an airway bill', () => {
  it('refuses shipped while the AWB is missing', async () => {
    const { order } = await paidOrder();
    await setFulfillmentStatus(order.orderNumber, 'processing', 'picking', actor);
    await setFulfillmentStatus(order.orderNumber, 'ready_to_ship', 'packed', actor);

    await expect(
      setFulfillmentStatus(order.orderNumber, 'shipped', 'handed over', actor)
    ).rejects.toThrow(/AWB number and courier/i);
  });

  it('allows it once the AWB and courier are recorded', async () => {
    const { order } = await paidOrder();
    await setFulfillmentStatus(order.orderNumber, 'processing', 'picking', actor);
    await setFulfillmentStatus(order.orderNumber, 'ready_to_ship', 'packed', actor);
    await saveFulfillmentDetails(
      order.orderNumber,
      { awbCode: 'SR123456789', courierName: 'Delhivery', weightGrams: 450 },
      actor
    );

    await setFulfillmentStatus(order.orderNumber, 'shipped', 'handed to Delhivery', actor);
    const f = await readFulfillment(order.orderNumber);
    expect(f?.status).toBe('shipped');
    // Stamped when it first happened, from the transition, not typed in.
    expect(f?.shipment?.shippedAt).toBeInstanceOf(Date);
  });

  it('refuses half a tracking reference', async () => {
    const { order } = await paidOrder();
    await expect(
      saveFulfillmentDetails(order.orderNumber, { awbCode: 'SR999' }, actor)
    ).rejects.toThrow(/go together/i);
  });

  /** Two orders sharing an airway bill means one customer is told the
   *  other's parcel was delivered to them. */
  it('refuses the same AWB on a second order', async () => {
    const a = await paidOrder();
    const b = await paidOrder();
    await saveFulfillmentDetails(
      a.order.orderNumber,
      { awbCode: 'SRDUPLICATE1', courierName: 'Bluedart' },
      actor
    );
    await expect(
      saveFulfillmentDetails(
        b.order.orderNumber,
        { awbCode: 'SRDUPLICATE1', courierName: 'Bluedart' },
        actor
      )
    ).rejects.toThrow();
  });
});

describe('a cancelled order is never shipped', () => {
  it('refuses a status change', async () => {
    const { order } = await paidOrder();
    await cancelOrder(order.orderId, 'customer changed their mind');
    await expect(
      setFulfillmentStatus(order.orderNumber, 'processing', 'trying', actor)
    ).rejects.toThrow(/cancelled order cannot be shipped/i);
  });

  it('refuses shipment details', async () => {
    const { order } = await paidOrder();
    await cancelOrder(order.orderId, 'customer changed their mind');
    await expect(
      saveFulfillmentDetails(order.orderNumber, { awbCode: 'SR1', courierName: 'X' }, actor)
    ).rejects.toThrow(/cancelled order cannot be shipped/i);
  });
});

describe('measurements are recorded, never invented', () => {
  it('starts with nothing, because nothing has been weighed', async () => {
    const { order } = await paidOrder();
    const f = await readFulfillment(order.orderNumber);
    expect(f?.shipment).toBeNull();
  });

  it('keeps what it is given and leaves the rest null', async () => {
    const { order } = await paidOrder();
    await saveFulfillmentDetails(order.orderNumber, { weightGrams: 820 }, actor);
    const f = await readFulfillment(order.orderNumber);

    expect(f?.shipment?.weightGrams).toBe(820);
    expect(f?.shipment?.lengthCm).toBeNull();
  });

  it('refuses a zero or negative weight', async () => {
    const { order } = await paidOrder();
    await expect(
      getDb()
        .insert(orderFulfillments)
        .values({ orderId: order.orderId, weightGrams: 0 })
    ).rejects.toThrow();
  });

  /** A second save must not wipe fields the form did not send. */
  it('merges rather than overwrites', async () => {
    const { order } = await paidOrder();
    await saveFulfillmentDetails(order.orderNumber, { weightGrams: 500, lengthCm: 20 }, actor);
    await saveFulfillmentDetails(
      order.orderNumber,
      { awbCode: 'SRMERGE01', courierName: 'Ekart' },
      actor
    );

    const f = await readFulfillment(order.orderNumber);
    expect(f?.shipment).toMatchObject({
      weightGrams: 500,
      lengthCm: 20,
      awbCode: 'SRMERGE01',
      courierName: 'Ekart',
    });
  });
});

describe('payment and fulfilment stay separate', () => {
  it('moving fulfilment does not touch payment status', async () => {
    const { order } = await paidOrder();
    await setFulfillmentStatus(order.orderNumber, 'processing', 'picking', actor);

    const [row] = await getDb()
      .select({ p: orders.paymentStatus, f: orders.fulfillmentStatus })
      .from(orders)
      .where(eq(orders.id, order.orderId));

    expect(row.p).toBe('paid');
    expect(row.f).toBe('processing');
  });
});
