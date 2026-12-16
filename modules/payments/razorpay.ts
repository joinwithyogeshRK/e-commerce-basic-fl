import { createHmac, timingSafeEqual } from 'node:crypto';
import { AppError } from '@/core/errors/app-error';
import { log } from '@/core/observability/context';

/**
 * Razorpay, as this application uses it.
 *
 * Three things live here and nothing else: whether payments are configured,
 * how to open an order at the provider, and how to decide whether a thing
 * claiming to be from Razorpay actually is. The last one is the reason the
 * other two are allowed to exist — an order is marked paid only on evidence,
 * and this file is where evidence is defined.
 *
 * No SDK. Razorpay's REST API is two endpoints and an HMAC; a dependency
 * would add a supply-chain surface and an upgrade treadmill for less code
 * than this comment.
 */

const API = 'https://api.razorpay.com/v1';

export type RazorpayConfig = {
  keyId: string;
  keySecret: string;
  /** Separate from `keySecret` — Razorpay signs webhooks with its own. */
  webhookSecret: string;
};

/**
 * Reads the configuration, or explains precisely what is missing.
 *
 * Returns a result rather than throwing, because "payments are not set up"
 * is a normal state for this store to be in and the storefront has to render
 * sensibly in it. Only the code paths that actually need to charge someone
 * escalate that to an error.
 */
export function readRazorpayConfig(
  env: NodeJS.ProcessEnv = process.env
): { configured: true; config: RazorpayConfig } | { configured: false; missing: string[] } {
  const keyId = env.RAZORPAY_KEY_ID?.trim();
  const keySecret = env.RAZORPAY_KEY_SECRET?.trim();
  const webhookSecret = env.RAZORPAY_WEBHOOK_SECRET?.trim();

  const missing: string[] = [];
  if (!keyId) missing.push('RAZORPAY_KEY_ID');
  if (!keySecret) missing.push('RAZORPAY_KEY_SECRET');
  if (!webhookSecret) missing.push('RAZORPAY_WEBHOOK_SECRET');

  if (missing.length > 0) return { configured: false, missing };
  return { configured: true, config: { keyId: keyId!, keySecret: keySecret!, webhookSecret: webhookSecret! } };
}

export function isRazorpayConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return readRazorpayConfig(env).configured;
}

/** The config, or a 503 naming what to set. Use where a charge is required. */
export function requireRazorpayConfig(env: NodeJS.ProcessEnv = process.env): RazorpayConfig {
  const result = readRazorpayConfig(env);
  if (!result.configured) {
    throw new AppError(
      'DEPENDENCY_UNAVAILABLE',
      'Online payment is not available yet.',
      { details: { missing: result.missing } }
    );
  }
  return result.config;
}

/* ------------------------------------------------------------------ *
 *  Signatures
 * ------------------------------------------------------------------ */

/**
 * Constant-time comparison of two hex digests.
 *
 * `timingSafeEqual` throws on a length mismatch, which would itself leak a
 * bit, so lengths are checked first and a mismatch returns false rather than
 * raising. A signature of the wrong length is simply not a valid signature.
 */
function safeEqualHex(a: string, b: string): boolean {
  const left = Buffer.from(a, 'hex');
  const right = Buffer.from(b, 'hex');
  if (left.length === 0 || left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

/**
 * Verifies the signature Razorpay Checkout hands back to the browser.
 *
 * `HMAC_SHA256(razorpay_order_id + "|" + razorpay_payment_id, key_secret)`.
 *
 * This is a convenience, not an authority. It arrives through a browser we
 * do not control, so it proves only that whoever produced it holds the key
 * secret — which is good enough to show a success screen, and not good
 * enough to move money. The webhook is what confirms an order.
 */
export function verifyCheckoutSignature(
  params: { orderId: string; paymentId: string; signature: string },
  config: RazorpayConfig
): boolean {
  const expected = createHmac('sha256', config.keySecret)
    .update(`${params.orderId}|${params.paymentId}`)
    .digest('hex');
  return safeEqualHex(expected, params.signature);
}

/**
 * Verifies a webhook delivery.
 *
 * `HMAC_SHA256(raw_request_body, webhook_secret)` against the
 * `X-Razorpay-Signature` header. The body must be the bytes as received —
 * parsing and re-serialising JSON changes whitespace and key order and
 * invalidates the digest, which is why the route reads `req.text()`.
 */
export function verifyWebhookSignature(
  rawBody: string,
  signature: string | null,
  config: RazorpayConfig
): boolean {
  if (!signature) return false;
  const expected = createHmac('sha256', config.webhookSecret).update(rawBody).digest('hex');
  return safeEqualHex(expected, signature);
}

/* ------------------------------------------------------------------ *
 *  Orders
 * ------------------------------------------------------------------ */

export type RazorpayOrder = {
  id: string;
  amount: number;
  currency: string;
  status: string;
};

/**
 * Opens an order at Razorpay.
 *
 * `amount` is in minor units, which is also what Razorpay expects, so no
 * conversion happens here and no float is involved.
 *
 * `receipt` carries our own order number so a human reconciling the two
 * systems has something to join on.
 */
export async function createRazorpayOrder(
  input: { amountMinor: number; currency: string; receipt: string; notes?: Record<string, string> },
  config: RazorpayConfig
): Promise<RazorpayOrder> {
  const auth = Buffer.from(`${config.keyId}:${config.keySecret}`).toString('base64');

  let response: Response;
  try {
    response = await fetch(`${API}/orders`, {
      method: 'POST',
      headers: {
        authorization: `Basic ${auth}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        amount: input.amountMinor,
        currency: input.currency,
        receipt: input.receipt,
        notes: input.notes,
      }),
    });
  } catch (error) {
    log().error('payments.razorpay_unreachable', { error: String(error) });
    throw new AppError('DEPENDENCY_UNAVAILABLE', 'Could not reach the payment provider.');
  }

  const body = (await response.json().catch(() => null)) as
    | (RazorpayOrder & { error?: { description?: string } })
    | null;

  if (!response.ok || !body?.id) {
    // The provider's own wording often names our account or key state, so it
    // is logged and not returned.
    log().error('payments.razorpay_order_failed', {
      status: response.status,
      reason: body?.error?.description ?? 'unknown',
    });
    throw new AppError('DEPENDENCY_UNAVAILABLE', 'Could not start a payment. Please try again.');
  }

  return { id: body.id, amount: body.amount, currency: body.currency, status: body.status };
}
