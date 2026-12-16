import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  isRazorpayConfigured,
  readRazorpayConfig,
  requireRazorpayConfig,
  verifyCheckoutSignature,
  verifyWebhookSignature,
  type RazorpayConfig,
} from '@/modules/payments/razorpay';

/**
 * Signature verification is the whole security boundary for payments.
 *
 * `confirmOrderPayment` is the only thing that can mark an order paid, and
 * the only caller that reaches it is a webhook whose HMAC matched. So these
 * tests are not about Razorpay; they are about whether an attacker who can
 * POST to our webhook endpoint can mint a paid order.
 */

const config: RazorpayConfig = {
  keyId: 'rzp_test_key',
  keySecret: 'key-secret-value',
  webhookSecret: 'webhook-secret-value',
};

const sign = (payload: string, secret: string) =>
  createHmac('sha256', secret).update(payload).digest('hex');

describe('checkout callback signature', () => {
  const params = { orderId: 'order_ABC123', paymentId: 'pay_XYZ789' };

  it('accepts a signature over order|payment with the key secret', () => {
    const signature = sign(`${params.orderId}|${params.paymentId}`, config.keySecret);
    expect(verifyCheckoutSignature({ ...params, signature }, config)).toBe(true);
  });

  it('rejects a signature made with the webhook secret', () => {
    // The two secrets are different values and must not be interchangeable.
    const signature = sign(`${params.orderId}|${params.paymentId}`, config.webhookSecret);
    expect(verifyCheckoutSignature({ ...params, signature }, config)).toBe(false);
  });

  it('rejects a signature for a different payment', () => {
    const signature = sign(`${params.orderId}|pay_SOMETHING_ELSE`, config.keySecret);
    expect(verifyCheckoutSignature({ ...params, signature }, config)).toBe(false);
  });

  it('rejects a signature for a different order', () => {
    const signature = sign(`order_OTHER|${params.paymentId}`, config.keySecret);
    expect(verifyCheckoutSignature({ ...params, signature }, config)).toBe(false);
  });

  it('rejects empty, short and non-hex signatures without throwing', () => {
    // `timingSafeEqual` raises on a length mismatch; a malformed signature
    // must be a quiet false, not a 500 that reveals it got that far.
    for (const signature of ['', 'abc', 'zz'.repeat(32), '0'.repeat(63)]) {
      expect(() => verifyCheckoutSignature({ ...params, signature }, config)).not.toThrow();
      expect(verifyCheckoutSignature({ ...params, signature }, config)).toBe(false);
    }
  });
});

describe('webhook signature', () => {
  const body = JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: { id: 'pay_1' } } } });

  it('accepts an HMAC over the exact bytes received', () => {
    expect(verifyWebhookSignature(body, sign(body, config.webhookSecret), config)).toBe(true);
  });

  it('rejects the same payload re-serialised differently', () => {
    // The reason the route reads req.text() rather than letting the wrapper
    // parse: JSON.parse followed by JSON.stringify changes key order and
    // whitespace, and the digest no longer matches.
    const reserialised = JSON.stringify(JSON.parse(body), ['payload', 'payment', 'entity', 'id', 'event']);
    expect(reserialised).not.toBe(body);
    expect(verifyWebhookSignature(reserialised, sign(body, config.webhookSecret), config)).toBe(false);
  });

  it('rejects a missing signature header', () => {
    expect(verifyWebhookSignature(body, null, config)).toBe(false);
  });

  it('rejects a signature made with the key secret', () => {
    expect(verifyWebhookSignature(body, sign(body, config.keySecret), config)).toBe(false);
  });

  it('rejects a body altered after signing', () => {
    const signature = sign(body, config.webhookSecret);
    const tampered = body.replace('pay_1', 'pay_2');
    expect(verifyWebhookSignature(tampered, signature, config)).toBe(false);
  });
});

describe('configuration', () => {
  it('names every missing variable rather than failing vaguely', () => {
    const result = readRazorpayConfig({} as NodeJS.ProcessEnv);
    expect(result.configured).toBe(false);
    if (result.configured) throw new Error('expected unconfigured');
    expect(result.missing).toEqual([
      'RAZORPAY_KEY_ID',
      'RAZORPAY_KEY_SECRET',
      'RAZORPAY_WEBHOOK_SECRET',
    ]);
  });

  it('treats whitespace as absent', () => {
    const env = {
      RAZORPAY_KEY_ID: '  ',
      RAZORPAY_KEY_SECRET: 'x',
      RAZORPAY_WEBHOOK_SECRET: 'y',
    } as unknown as NodeJS.ProcessEnv;
    expect(isRazorpayConfigured(env)).toBe(false);
  });

  it('refuses to charge when unconfigured, and says what is missing', () => {
    expect(() => requireRazorpayConfig({} as NodeJS.ProcessEnv)).toThrowError(
      /not available yet/i
    );
  });

  it('is configured only when all three are present', () => {
    const env = {
      RAZORPAY_KEY_ID: 'rzp_test_key',
      RAZORPAY_KEY_SECRET: 'secret',
      RAZORPAY_WEBHOOK_SECRET: 'hook',
    } as unknown as NodeJS.ProcessEnv;
    expect(isRazorpayConfigured(env)).toBe(true);
  });
});
