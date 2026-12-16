import { and, eq } from 'drizzle-orm';
import { getDb } from '@/core/db/client';
import { AppError } from '@/core/errors/app-error';
import { log } from '@/core/observability/context';
import { orders } from '@/modules/orders/schema';
import { confirmOrderPayment } from '@/modules/orders/order-service';
import { paymentAttempts } from './schema';
import {
  createRazorpayOrder,
  requireRazorpayConfig,
  verifyCheckoutSignature,
  verifyWebhookSignature,
  type RazorpayConfig,
} from './razorpay';

const PROVIDER = 'razorpay';

export type PaymentIntent = {
  provider: typeof PROVIDER;
  /** Razorpay's order handle, which the browser SDK needs. */
  providerOrderId: string;
  /** Publishable. The secret never leaves the server. */
  keyId: string;
  amountMinor: number;
  currency: string;
  orderNumber: string;
};

/**
 * Opens a payment for one of our orders.
 *
 * The amount comes from the order row, never from the request. A client that
 * could name its own figure would be choosing what to pay.
 *
 * Re-entrant by design: a customer who reloads the payment page, or whose
 * first attempt was abandoned, gets the existing intent back rather than a
 * second one. Razorpay is happy to be asked twice; our books are not.
 */
export async function createPaymentIntent(
  params: { orderNumber: string; userId: string },
  env: NodeJS.ProcessEnv = process.env
): Promise<PaymentIntent> {
  const config = requireRazorpayConfig(env);
  const db = getDb();

  const [order] = await db
    .select()
    .from(orders)
    // Ownership is part of the lookup, not a check afterwards — a foreign
    // order number is "not found", never "forbidden".
    .where(and(eq(orders.orderNumber, params.orderNumber), eq(orders.userId, params.userId)))
    .limit(1);

  if (!order) throw AppError.notFound('Order');
  if (order.paymentStatus === 'paid') {
    throw AppError.conflict('This order has already been paid.');
  }
  if (order.status === 'cancelled') {
    throw AppError.conflict('This order was cancelled.');
  }

  const [existing] = await db
    .select()
    .from(paymentAttempts)
    .where(and(eq(paymentAttempts.orderId, order.id), eq(paymentAttempts.status, 'created')))
    .limit(1);

  if (existing) {
    return {
      provider: PROVIDER,
      providerOrderId: existing.providerOrderId,
      keyId: config.keyId,
      amountMinor: existing.amount,
      currency: existing.currency,
      orderNumber: order.orderNumber,
    };
  }

  const providerOrder = await createRazorpayOrder(
    {
      amountMinor: order.grandTotal,
      currency: order.currency,
      receipt: order.orderNumber,
      notes: { orderNumber: order.orderNumber },
    },
    config
  );

  await db.insert(paymentAttempts).values({
    orderId: order.id,
    provider: PROVIDER,
    providerOrderId: providerOrder.id,
    status: 'created',
    amount: order.grandTotal,
    currency: order.currency,
  });

  log().info('payments.intent_created', {
    orderNumber: order.orderNumber,
    providerOrderId: providerOrder.id,
  });

  return {
    provider: PROVIDER,
    providerOrderId: providerOrder.id,
    keyId: config.keyId,
    amountMinor: order.grandTotal,
    currency: order.currency,
    orderNumber: order.orderNumber,
  };
}

/**
 * The browser's report that Checkout succeeded.
 *
 * The signature proves the caller holds the key secret, so this is not
 * nothing — but it arrives through a browser, and **it does not mark the
 * order paid**. It records that a payment id now exists and lets the
 * storefront stop showing a spinner. The webhook decides the money.
 *
 * Returning "we have you, confirmation to follow" rather than "paid" is the
 * honest answer at this point, and it is also the correct one: a payment can
 * be authorised and then fail to capture.
 */
export async function recordCheckoutCallback(
  params: {
    orderNumber: string;
    userId: string;
    providerOrderId: string;
    providerPaymentId: string;
    signature: string;
  },
  env: NodeJS.ProcessEnv = process.env
): Promise<{ acknowledged: true; paymentStatus: string }> {
  const config = requireRazorpayConfig(env);
  const db = getDb();

  const valid = verifyCheckoutSignature(
    {
      orderId: params.providerOrderId,
      paymentId: params.providerPaymentId,
      signature: params.signature,
    },
    config
  );

  if (!valid) {
    log().warn('payments.checkout_signature_invalid', {
      orderNumber: params.orderNumber,
      providerOrderId: params.providerOrderId,
    });
    throw AppError.validation('That payment could not be verified.');
  }

  const [order] = await db
    .select()
    .from(orders)
    .where(and(eq(orders.orderNumber, params.orderNumber), eq(orders.userId, params.userId)))
    .limit(1);

  if (!order) throw AppError.notFound('Order');

  await db
    .update(paymentAttempts)
    .set({ providerPaymentId: params.providerPaymentId, updatedAt: new Date() })
    .where(
      and(
        eq(paymentAttempts.orderId, order.id),
        eq(paymentAttempts.providerOrderId, params.providerOrderId)
      )
    );

  return { acknowledged: true, paymentStatus: order.paymentStatus };
}

/* ------------------------------------------------------------------ *
 *  Webhook — the only path to paid
 * ------------------------------------------------------------------ */

type RazorpayWebhookEvent = {
  event?: string;
  payload?: {
    payment?: {
      entity?: {
        id?: string;
        order_id?: string;
        amount?: number;
        currency?: string;
        status?: string;
        error_description?: string;
      };
    };
  };
};

/**
 * Handles a signed Razorpay webhook.
 *
 * This is the only function in the application that can cause an order to
 * become paid, and it refuses to on anything less than:
 *
 *   1. a valid HMAC over the raw bytes, using the webhook secret;
 *   2. a `payment.captured` event — authorised is not captured, and money
 *      that has only been authorised has not moved;
 *   3. a provider order id we actually opened; and
 *   4. an amount and currency matching what we asked for, to the minor unit.
 *
 * Anything else is recorded and ignored. (4) matters more than it looks: a
 * valid signature proves the message came from Razorpay, not that it is
 * about the sum we intended to collect.
 *
 * `confirmOrderPayment` is idempotent by state, so a redelivered webhook —
 * which Razorpay will send — commits stock once and returns quietly.
 */
export async function handleRazorpayWebhook(
  rawBody: string,
  signature: string | null,
  env: NodeJS.ProcessEnv = process.env
): Promise<{ handled: boolean; reason?: string }> {
  const config: RazorpayConfig = requireRazorpayConfig(env);

  if (!verifyWebhookSignature(rawBody, signature, config)) {
    log().warn('payments.webhook_signature_invalid');
    // Deliberately not "which part was wrong".
    throw AppError.validation('Invalid signature.');
  }

  let event: RazorpayWebhookEvent;
  try {
    event = JSON.parse(rawBody) as RazorpayWebhookEvent;
  } catch {
    throw AppError.validation('Malformed webhook body.');
  }

  const entity = event.payload?.payment?.entity;
  const providerOrderId = entity?.order_id;

  if (!providerOrderId) {
    return { handled: false, reason: 'no order id in payload' };
  }

  const db = getDb();
  const [attempt] = await db
    .select()
    .from(paymentAttempts)
    .where(
      and(
        eq(paymentAttempts.provider, PROVIDER),
        eq(paymentAttempts.providerOrderId, providerOrderId)
      )
    )
    .limit(1);

  if (!attempt) {
    // A signed event for an order we never opened. Worth seeing in logs —
    // it means two environments share a webhook endpoint, or a secret has
    // been reused.
    log().warn('payments.webhook_unknown_order', { providerOrderId });
    return { handled: false, reason: 'unknown order' };
  }

  // Failures are recorded, not acted on.
  if (event.event !== 'payment.captured') {
    const failed = event.event === 'payment.failed';
    await db
      .update(paymentAttempts)
      .set({
        status: failed ? 'failed' : attempt.status,
        providerPaymentId: entity?.id ?? attempt.providerPaymentId,
        failureReason: failed ? (entity?.error_description ?? 'declined') : attempt.failureReason,
        providerPayload: event as unknown as Record<string, unknown>,
        updatedAt: new Date(),
      })
      .where(eq(paymentAttempts.id, attempt.id));

    log().info('payments.webhook_recorded', { event: event.event, providerOrderId });
    return { handled: true, reason: event.event };
  }

  // A captured event whose numbers disagree with ours is not our payment.
  if (entity?.amount !== attempt.amount || entity?.currency !== attempt.currency) {
    log().error('payments.webhook_amount_mismatch', {
      providerOrderId,
      expectedAmount: attempt.amount,
      expectedCurrency: attempt.currency,
      receivedAmount: entity?.amount,
      receivedCurrency: entity?.currency,
    });
    throw AppError.conflict('Payment amount does not match the order.');
  }

  await db
    .update(paymentAttempts)
    .set({
      status: 'captured',
      providerPaymentId: entity.id ?? attempt.providerPaymentId,
      providerPayload: event as unknown as Record<string, unknown>,
      updatedAt: new Date(),
    })
    .where(eq(paymentAttempts.id, attempt.id));

  await confirmOrderPayment(attempt.orderId);

  log().info('payments.captured', {
    providerOrderId,
    providerPaymentId: entity.id,
    orderId: attempt.orderId,
  });

  return { handled: true, reason: 'payment.captured' };
}
