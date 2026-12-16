import { createHmac } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { getDb } from '@/core/db/client';
import { checkout } from '@/modules/orders/checkout-service';
import { orders } from '@/modules/orders/schema';
import { paymentAttempts } from '@/modules/payments/schema';
import { handleRazorpayWebhook } from '@/modules/payments/payment-service';
import { inventory } from '@/modules/inventory/schema';
import {
  configuredCheckout,
  createCheckoutFixture,
  ensureRoles,
  resetDatabase,
  teardown,
} from '../helpers/db';

/**
 * The webhook is the only path to a paid order, so these tests are about
 * what it refuses.
 *
 * Every one of them drives `handleRazorpayWebhook` directly with a body and a
 * signature, because that is the attack surface: anyone can POST to the
 * endpoint. Nothing here calls `confirmOrderPayment` itself — if it did, it
 * would be testing that the function works rather than that it is reachable
 * only on evidence.
 */

const ENV = {
  RAZORPAY_KEY_ID: 'rzp_test_key',
  RAZORPAY_KEY_SECRET: 'key-secret-value',
  RAZORPAY_WEBHOOK_SECRET: 'webhook-secret-value',
} as unknown as NodeJS.ProcessEnv;

const db = () => getDb();

const signWebhook = (body: string, secret = ENV.RAZORPAY_WEBHOOK_SECRET!) =>
  createHmac('sha256', secret).update(body).digest('hex');

/** An order with a `created` payment attempt, as the intent route would leave it. */
async function orderAwaitingPayment() {
  const f = await createCheckoutFixture();
  const result = await checkout(f.userId, { addressId: f.addressId }, `op-${randomUUID()}`);
  const order = result.order;

  const providerOrderId = `order_${randomUUID().replace(/-/g, '').slice(0, 14)}`;
  await db().insert(paymentAttempts).values({
    orderId: order.orderId,
    provider: 'razorpay',
    providerOrderId,
    status: 'created',
    amount: order.grandTotal,
    currency: order.currency,
  });

  return { order, providerOrderId, variantId: f.variantId };
}

function capturedEvent(providerOrderId: string, amount: number, currency: string) {
  return JSON.stringify({
    event: 'payment.captured',
    payload: {
      payment: {
        entity: {
          id: `pay_${randomUUID().replace(/-/g, '').slice(0, 14)}`,
          order_id: providerOrderId,
          amount,
          currency,
          status: 'captured',
        },
      },
    },
  });
}

beforeAll(ensureRoles);
beforeEach(resetDatabase);
afterAll(teardown);

describe('an order becomes paid only on verified evidence', () => {
  it('refuses an unsigned webhook', async () => {
    await configuredCheckout(async () => {
      const { order, providerOrderId } = await orderAwaitingPayment();
      const body = capturedEvent(providerOrderId, order.grandTotal, order.currency);

      await expect(handleRazorpayWebhook(body, null, ENV)).rejects.toMatchObject({
        code: 'VALIDATION_FAILED',
      });

      const [after] = await db().select().from(orders).where(eq(orders.id, order.orderId));
      expect(after.paymentStatus).toBe('unpaid');
    });
  });

  it('refuses a webhook signed with the wrong secret', async () => {
    await configuredCheckout(async () => {
      const { order, providerOrderId } = await orderAwaitingPayment();
      const body = capturedEvent(providerOrderId, order.grandTotal, order.currency);

      await expect(
        handleRazorpayWebhook(body, signWebhook(body, 'not-the-secret'), ENV)
      ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });

      const [after] = await db().select().from(orders).where(eq(orders.id, order.orderId));
      expect(after.paymentStatus).toBe('unpaid');
    });
  });

  it('refuses a body altered after it was signed', async () => {
    await configuredCheckout(async () => {
      const { order, providerOrderId } = await orderAwaitingPayment();
      const body = capturedEvent(providerOrderId, order.grandTotal, order.currency);
      const signature = signWebhook(body);

      // The classic: sign a small amount, deliver a large one.
      const tampered = body.replace(`"amount":${order.grandTotal}`, `"amount":1`);

      await expect(handleRazorpayWebhook(tampered, signature, ENV)).rejects.toMatchObject({
        code: 'VALIDATION_FAILED',
      });

      const [after] = await db().select().from(orders).where(eq(orders.id, order.orderId));
      expect(after.paymentStatus).toBe('unpaid');
    });
  });

  it('refuses a correctly signed capture whose amount disagrees with the order', async () => {
    await configuredCheckout(async () => {
      const { order, providerOrderId } = await orderAwaitingPayment();
      // Validly signed — just not for the sum we asked to collect. A real
      // signature proves the message came from Razorpay, not that it is
      // about our money.
      const body = capturedEvent(providerOrderId, 1, order.currency);

      await expect(handleRazorpayWebhook(body, signWebhook(body), ENV)).rejects.toMatchObject({
        code: 'CONFLICT',
      });

      const [after] = await db().select().from(orders).where(eq(orders.id, order.orderId));
      expect(after.paymentStatus).toBe('unpaid');
    });
  });

  it('ignores a signed event for an order it never opened', async () => {
    await configuredCheckout(async () => {
      const body = capturedEvent('order_never_seen', 1000, 'INR');
      const result = await handleRazorpayWebhook(body, signWebhook(body), ENV);
      expect(result).toMatchObject({ handled: false, reason: 'unknown order' });
    });
  });

  it('records a failure without touching the order', async () => {
    await configuredCheckout(async () => {
      const { order, providerOrderId } = await orderAwaitingPayment();
      const body = JSON.stringify({
        event: 'payment.failed',
        payload: {
          payment: {
            entity: { id: 'pay_dead', order_id: providerOrderId, error_description: 'card declined' },
          },
        },
      });

      const result = await handleRazorpayWebhook(body, signWebhook(body), ENV);
      expect(result.handled).toBe(true);

      const [attempt] = await db()
        .select()
        .from(paymentAttempts)
        .where(eq(paymentAttempts.providerOrderId, providerOrderId));
      expect(attempt.status).toBe('failed');
      expect(attempt.failureReason).toBe('card declined');

      const [after] = await db().select().from(orders).where(eq(orders.id, order.orderId));
      expect(after.paymentStatus).toBe('unpaid');
      expect(after.status).toBe('pending');
    });
  });

  it('does not pay an order on authorised alone', async () => {
    await configuredCheckout(async () => {
      const { order, providerOrderId } = await orderAwaitingPayment();
      const body = JSON.stringify({
        event: 'payment.authorized',
        payload: {
          payment: { entity: { id: 'pay_auth', order_id: providerOrderId, amount: order.grandTotal } },
        },
      });

      await handleRazorpayWebhook(body, signWebhook(body), ENV);

      const [after] = await db().select().from(orders).where(eq(orders.id, order.orderId));
      // Authorised money has not moved.
      expect(after.paymentStatus).toBe('unpaid');
    });
  });
});

describe('a verified capture', () => {
  it('pays the order and commits the stock it was holding', async () => {
    await configuredCheckout(async () => {
      const { order, providerOrderId, variantId } = await orderAwaitingPayment();

      const [held] = await db().select().from(inventory).where(eq(inventory.variantId, variantId));
      expect(held.reserved).toBeGreaterThan(0);

      const body = capturedEvent(providerOrderId, order.grandTotal, order.currency);
      const result = await handleRazorpayWebhook(body, signWebhook(body), ENV);
      expect(result).toMatchObject({ handled: true, reason: 'payment.captured' });

      const [after] = await db().select().from(orders).where(eq(orders.id, order.orderId));
      expect(after.paymentStatus).toBe('paid');
      expect(after.status).toBe('confirmed');
      // The expiry sweep must now ignore it — the stock is committed, not held.
      expect(after.reservationExpiresAt).toBeNull();

      const [committed] = await db()
        .select()
        .from(inventory)
        .where(eq(inventory.variantId, variantId));
      expect(committed.reserved).toBe(0);
      expect(committed.onHand).toBeLessThan(held.onHand);
    });
  });

  it('survives redelivery without charging stock twice', async () => {
    await configuredCheckout(async () => {
      const { order, providerOrderId, variantId } = await orderAwaitingPayment();
      const body = capturedEvent(providerOrderId, order.grandTotal, order.currency);
      const signature = signWebhook(body);

      // Razorpay retries. It will send this again.
      await handleRazorpayWebhook(body, signature, ENV);
      const [once] = await db().select().from(inventory).where(eq(inventory.variantId, variantId));

      await handleRazorpayWebhook(body, signature, ENV);
      const [twice] = await db().select().from(inventory).where(eq(inventory.variantId, variantId));

      expect(twice.onHand).toBe(once.onHand);
      expect(twice.reserved).toBe(once.reserved);

      const [after] = await db().select().from(orders).where(eq(orders.id, order.orderId));
      expect(after.paymentStatus).toBe('paid');
    });
  });
});

describe('when Razorpay is not configured', () => {
  it('refuses the webhook rather than silently accepting it', async () => {
    await configuredCheckout(async () => {
      const body = capturedEvent('order_x', 100, 'INR');
      await expect(
        handleRazorpayWebhook(body, signWebhook(body), {} as NodeJS.ProcessEnv)
      ).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });
    });
  });
});
