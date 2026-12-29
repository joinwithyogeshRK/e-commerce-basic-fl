import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { getDb } from '@/core/db/client';
import { orders, shipments } from '@/modules/orders/schema';
import { shipmentDispatches, shipmentEvents } from '@/modules/shipping/schema';
import {
  bookShipment,
  getTracking,
  handleShiprocketWebhook,
  recordScans,
} from '@/modules/shipping/shipping-service';
import { computeTotals, quoteCheckout, serializeQuote } from '@/modules/orders/checkout-service';
import { resolveShipping } from '@/modules/orders/checkout-config';
import { minor } from '@/core/money';
import { checkout } from '@/modules/orders/checkout-service';
import {
  configuredCheckout,
  createCheckoutFixture,
  ensureRoles,
  resetDatabase,
  teardown,
} from '../helpers/db';

/**
 * Delivery dispatch and courier scans.
 *
 * The courier is never called here — these cover what happens to our own data
 * when it answers, and what happens when something claiming to be the courier
 * is not.
 */

const db = () => getDb();

const ENV = {
  SHIPROCKET_EMAIL: 'api@atlasco.test',
  SHIPROCKET_PASSWORD: 'secret',
  SHIPROCKET_PICKUP_LOCATION: 'Primary',
  SHIPROCKET_PICKUP_POSTCODE: '400020',
  SHIPROCKET_WEBHOOK_TOKEN: 'hook-token-abcdef',
} as unknown as NodeJS.ProcessEnv;

/** An order with a shipment and a dispatch row carrying an AWB. */
async function shippedOrder(awb = `AWB${randomUUID().slice(0, 8)}`) {
  const f = await createCheckoutFixture();
  const result = await checkout(f.userId, { addressId: f.addressId }, `op-${randomUUID()}`);
  const [order] = await db().select().from(orders).where(eq(orders.id, result.order.orderId));

  const [shipment] = await db()
    .insert(shipments)
    .values({ orderId: order.id, status: 'pending' })
    .returning();

  await db().insert(shipmentDispatches).values({
    shipmentId: shipment.id,
    provider: 'shiprocket',
    providerOrderId: '12345',
    providerShipmentId: '67890',
    awbCode: awb,
    courierName: 'Test Courier',
  });

  return { order, shipment, awb, userId: f.userId };
}

function webhookBody(awb: string, status: string, scans: { date: string; activity: string }[]) {
  return JSON.stringify({ awb, current_status: status, scans });
}

beforeAll(ensureRoles);
beforeEach(resetDatabase);
afterAll(teardown);

describe('the courier webhook', () => {
  it('refuses a request with no api key', async () => {
    await configuredCheckout(async () => {
      const { awb } = await shippedOrder();
      const body = webhookBody(awb, 'Delivered', []);

      await expect(handleShiprocketWebhook(body, null, ENV)).rejects.toMatchObject({
        code: 'VALIDATION_FAILED',
      });
    });
  });

  it('refuses a wrong api key', async () => {
    await configuredCheckout(async () => {
      const { awb } = await shippedOrder();
      const body = webhookBody(awb, 'Delivered', []);

      await expect(handleShiprocketWebhook(body, 'not-the-token', ENV)).rejects.toMatchObject({
        code: 'VALIDATION_FAILED',
      });
    });
  });

  it('refuses a key of the wrong length without throwing on the comparison', async () => {
    await configuredCheckout(async () => {
      const { awb } = await shippedOrder();
      const body = webhookBody(awb, 'Delivered', []);
      // `timingSafeEqual` raises on mismatched buffers; a short token must be
      // a quiet refusal, not a 500.
      for (const key of ['', 'x', 'hook-token-abcdefGHIJKLMNOP']) {
        await expect(handleShiprocketWebhook(body, key, ENV)).rejects.toMatchObject({
          code: 'VALIDATION_FAILED',
        });
      }
    });
  });

  it('ignores a signed push for an airway bill it never booked', async () => {
    await configuredCheckout(async () => {
      const body = webhookBody('AWB-NEVER-SEEN', 'Delivered', []);
      const result = await handleShiprocketWebhook(body, ENV.SHIPROCKET_WEBHOOK_TOKEN!, ENV);
      expect(result).toMatchObject({ handled: false, reason: 'unknown awb' });
    });
  });

  it('records scans and advances the shipment', async () => {
    await configuredCheckout(async () => {
      const { awb, shipment } = await shippedOrder();
      const body = webhookBody(awb, 'Out For Delivery', [
        { date: '2026-12-16 09:00:00', activity: 'Picked up' },
        { date: '2026-12-16 14:00:00', activity: 'Out for delivery' },
      ]);

      const result = await handleShiprocketWebhook(body, ENV.SHIPROCKET_WEBHOOK_TOKEN!, ENV);
      expect(result).toMatchObject({ handled: true, inserted: 2 });

      const [after] = await db().select().from(shipments).where(eq(shipments.id, shipment.id));
      expect(after.status).toBe('in_transit');
      expect(after.shippedAt).not.toBeNull();
    });
  });

  it('is idempotent across redelivery', async () => {
    await configuredCheckout(async () => {
      const { awb, shipment } = await shippedOrder();
      const body = webhookBody(awb, 'Delivered', [
        { date: '2026-12-16 09:00:00', activity: 'Picked up' },
        { date: '2026-12-17 11:30:00', activity: 'Delivered' },
      ]);

      const first = await handleShiprocketWebhook(body, ENV.SHIPROCKET_WEBHOOK_TOKEN!, ENV);
      const second = await handleShiprocketWebhook(body, ENV.SHIPROCKET_WEBHOOK_TOKEN!, ENV);

      expect(first.inserted).toBe(2);
      // Couriers redeliver. The dedupe index is what makes that harmless.
      expect(second.inserted).toBe(0);

      const events = await db()
        .select()
        .from(shipmentEvents)
        .where(eq(shipmentEvents.shipmentId, shipment.id));
      expect(events).toHaveLength(2);
    });
  });

  it('does not mark an undelivered parcel delivered', async () => {
    await configuredCheckout(async () => {
      const { awb, shipment } = await shippedOrder();
      const body = webhookBody(awb, 'Undelivered', [
        { date: '2026-12-17 11:30:00', activity: 'Customer not available' },
      ]);

      await handleShiprocketWebhook(body, ENV.SHIPROCKET_WEBHOOK_TOKEN!, ENV);

      const [after] = await db().select().from(shipments).where(eq(shipments.id, shipment.id));
      expect(after.status).toBe('failed');
      expect(after.deliveredAt).toBeNull();
    });
  });

  it('refuses the webhook when the courier account is not configured', async () => {
    await configuredCheckout(async () => {
      const body = webhookBody('AWB1', 'Delivered', []);
      await expect(
        handleShiprocketWebhook(body, 'anything', {} as unknown as NodeJS.ProcessEnv)
      ).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });
    });
  });
});

describe('booking refuses before it reaches the courier', () => {
  it('refuses an unpaid order', async () => {
    await configuredCheckout(async () => {
      const f = await createCheckoutFixture();
      const placed = await checkout(f.userId, { addressId: f.addressId }, `op-${randomUUID()}`);

      // Reached with a full config, so this is the unpaid check refusing —
      // not the provider being absent. Shipping goods nobody has paid for is
      // a decision for a human with a reason, not a side effect of a button.
      await expect(
        bookShipment({ orderNumber: placed.order.orderNumber }, ENV)
      ).rejects.toMatchObject({ code: 'CONFLICT' });
    });
  });

  it('refuses an order that does not exist', async () => {
    await configuredCheckout(async () => {
      await expect(
        bookShipment({ orderNumber: 'AO-NOPE-000000' }, ENV)
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    });
  });

  it('refuses when the courier account is not configured', async () => {
    await configuredCheckout(async () => {
      const f = await createCheckoutFixture();
      const placed = await checkout(f.userId, { addressId: f.addressId }, `op-${randomUUID()}`);
      await expect(
        bookShipment({ orderNumber: placed.order.orderNumber }, {} as unknown as NodeJS.ProcessEnv)
      ).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });
    });
  });
});

describe('scan ordering and ownership', () => {
  it('returns the journey oldest first', async () => {
    await configuredCheckout(async () => {
      const { shipment, order, userId } = await shippedOrder();
      await recordScans(shipment.id, 'Delivered', [
        { status: 'Delivered', description: null, location: 'Mumbai', occurredAt: '2026-12-17 11:30:00' },
        { status: 'Picked up', description: null, location: 'Pune', occurredAt: '2026-12-16 09:00:00' },
      ]);

      const tracking = await getTracking(order.orderNumber, userId);
      expect(tracking?.events.map((e) => e.status)).toEqual(['Picked up', 'Delivered']);
    });
  });

  it('does not show one customer another customer’s parcel', async () => {
    await configuredCheckout(async () => {
      const mine = await shippedOrder();
      const theirs = await shippedOrder();

      // Scoped by user id, so a foreign order number is simply not found —
      // never "forbidden", which would confirm the number exists.
      expect(await getTracking(theirs.order.orderNumber, mine.userId)).toBeNull();
      expect(await getTracking(mine.order.orderNumber, mine.userId)).not.toBeNull();
    });
  });

  it('skips a scan with an unparseable date rather than storing an invalid one', async () => {
    await configuredCheckout(async () => {
      const { shipment } = await shippedOrder();
      const result = await recordScans(shipment.id, null, [
        { status: 'Bad', description: null, location: null, occurredAt: 'not a date' },
        { status: 'Good', description: null, location: null, occurredAt: '2026-12-16 09:00:00' },
      ]);
      expect(result.inserted).toBe(1);
    });
  });
});

describe('a quote never renders an unpriced total as zero', () => {
  it('withholds totals entirely when the courier could not price delivery', async () => {
    await configuredCheckout(
      async () => {
        const f = await createCheckoutFixture();
        const quote = await quoteCheckout(f.userId, { addressId: f.addressId });
        const serialised = serializeQuote(quote);

        // The failure this pins: `policy.configured` is true under `courier`
        // mode, so the serialiser used to emit the fallback zeros — a bag
        // with goods in it showing "Total 0.00".
        expect(serialised.totals).toBeNull();
        expect(serialised.deliveryUnavailable).toMatch(/courier account is not connected/i);
        expect(serialised.placeable).toBe(false);
      },
      { shipping: 'courier', tax: 'none' }
    );
  });

  it('refuses to place rather than shipping it for nothing', async () => {
    await configuredCheckout(
      async () => {
        const f = await createCheckoutFixture();
        await expect(
          checkout(f.userId, { addressId: f.addressId }, `op-${randomUUID()}`)
        ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
      },
      { shipping: 'courier', tax: 'none' }
    );
  });
});

describe('an unpriced courier delivery never becomes free', () => {
  it('refuses to total an order whose delivery has not been quoted', () => {
    // The whole point of the `courier` mode: falling through to zero here
    // would look exactly like a configured free-shipping store.
    const policy = {
      shipping: { mode: 'courier' as const },
      tax: { mode: 'none' as const },
      currency: 'INR',
      configured: true,
      missing: [],
    };
    expect(() => computeTotals([], policy)).toThrow(/not been priced/i);
  });

  it('prices it once the courier has quoted', () => {
    const policy = {
      shipping: { mode: 'courier' as const },
      tax: { mode: 'none' as const },
      currency: 'INR',
      configured: true,
      missing: [],
    };
    const resolved = resolveShipping(policy, minor(7850));
    const totals = computeTotals([], resolved);
    expect(totals.shippingTotal).toBe(7850);
  });

  it('leaves a flat policy alone', () => {
    const policy = {
      shipping: { mode: 'flat' as const, amount: minor(4900) },
      tax: { mode: 'none' as const },
      currency: 'INR',
      configured: true,
      missing: [],
    };
    // Applied unconditionally by callers, so it must be a no-op for every
    // mode that is already a number.
    expect(resolveShipping(policy, minor(9999))).toEqual(policy);
  });
});

describe('a delivery charge is never applied to a bag in another currency', () => {
  const policy = {
    shipping: { mode: 'flat' as const, amount: minor(9900) },
    tax: { mode: 'none' as const },
    currency: 'INR',
    configured: true,
    missing: [],
  };

  const line = (currency: string) => ({
    variantId: randomUUID(),
    productId: randomUUID(),
    variantTitle: null,
    productSlug: 'x',
    productTitle: 'X',
    sku: 'X',
    options: {},
    imageUrl: null,
    quantity: 1,
    unitPrice: minor(8800),
    lineSubtotal: minor(8800),
    currency,
  });

  it('prices a bag that matches', () => {
    const totals = computeTotals([line('INR')], policy);
    expect(totals.shippingTotal).toBe(9900);
    expect(totals.grandTotal).toBe(8800 + 9900);
  });

  /**
   * The regression. A flat charge configured as 9900 — ₹99 — used to be
   * added to a bag of dollars, because `Minor` is a bare integer and nothing
   * compared it against the bag. That produced "$88.00 + $99.00 = $187.00",
   * which is what twelve orders in the production database look like.
   */
  it('refuses a bag priced in something else', () => {
    expect(() => computeTotals([line('USD')], policy)).toThrow(/priced in USD/i);
  });
});
