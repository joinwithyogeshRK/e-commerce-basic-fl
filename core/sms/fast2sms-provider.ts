import type { SmsMessage, SmsProvider, SmsResult } from './types';
import { env } from '../config/env';
import { log } from '../observability/context';
import { maskPhone } from '../security/otp';

/**
 * Fast2SMS delivery adapter (DLT transactional route).
 *
 * Contract verified against the official documentation on 11 Dec 2026:
 *   POST https://www.fast2sms.com/dev/bulkV2        (docs.fast2sms.com/reference/dlt-sms-single)
 *   Header:  Authorization: <API_KEY>               (no scheme prefix)
 *   Body:    { sender_id, message, variables_values, route: "dlt", numbers }
 *   Success: { return: true,  request_id: string, message: string[] }
 *   Failure: { return: false, status_code: number, message: string }
 *
 * `message` is a DLT Message ID — not message text. Indian regulation requires
 * the wording to be pre-registered with the regulator, so the API receives a
 * template id plus pipe-separated variable values, which is why `SmsMessage`
 * carries `variables` alongside `body`.
 *
 * ── Scope: delivery only ────────────────────────────────────────────────────
 * Fast2SMS also exposes an OTP API (/dev/otp/send, /dev/otp/verify) that
 * generates AND verifies codes server-side. This adapter deliberately does not
 * use it; see docs/ARCHITECTURE.md §12 for the reasoning. Verification stays
 * in our own atomic, audited implementation, and this provider is a dumb pipe.
 */

const DEFAULT_BASE_URL = 'https://www.fast2sms.com';
const SEND_PATH = '/dev/bulkV2';
const TIMEOUT_MS = 10_000;

/**
 * Documented status codes that will never succeed on retry — a retry would
 * burn quota and delay the user without any chance of a different outcome.
 * (docs.fast2sms.com/reference/error-code-list)
 */
const PERMANENT_FAILURES = new Set([
  401, // Sender ID Missing
  402, // Message Text Missing
  403, // Route Missing
  405, // Numbers Missing
  406, // Invalid Sender ID
  407, // Invalid words used in message
  408, // Invalid Route
  409, // Invalid Route Authentication
  411, // Invalid Numbers
  412, // Invalid Authentication, Check Authorization Key
  413, // Authorization Key Disabled
  414, // IP blacklisted from Dev API section
  415, // Account Disabled or Blocked
  416, // Insufficient wallet balance
  424, // Invalid Message ID (or Template, Entity ID)
  425, // Invalid Template
  427, // Number blocked in Fast2SMS DND list
  428, // Quick API Access is disabled
  430, // API key disabled or revoked
  431, // API key expired
  432, // Request IP not allowed for this API key
  433, // API key lacks permission for this API
  434, // Variable value does not match the DLT variable type
  500, // Template/Sender ID/Entity blocked, or template not added in panel
  990, // Hitting a deprecated API
  996, // Website verification incomplete / bulk limit exceeded
  997, // Non-numeric variables_values on the OTP route
  998, // Route blocked on this account
  999, // Minimum ₹100 transaction required before API use
]);

/** Codes an operator must act on — they will not clear by themselves. */
const OPERATIONAL_ALERTS = new Set([415, 416, 430, 431, 433, 996, 998, 999]);

type Fast2SmsResponse = {
  return?: unknown;
  request_id?: unknown;
  status_code?: unknown;
  message?: unknown;
};

export class Fast2SmsProvider implements SmsProvider {
  readonly name = 'fast2sms';

  isConfigured(): boolean {
    return Boolean(
      env.FAST2SMS_API_KEY && env.FAST2SMS_SENDER_ID && env.FAST2SMS_MESSAGE_ID
    );
  }

  async send(message: SmsMessage): Promise<SmsResult> {
    if (!this.isConfigured()) {
      return this.fail('provider_not_configured', false);
    }

    // The documented `mobile`/`numbers` format is a 10-digit Indian number.
    // Anything else is rejected here rather than sent and silently dropped.
    const national = toIndianNational(message.to);
    if (!national) {
      return this.fail('unsupported_destination_country', false);
    }

    const variables = message.variables;
    if (!variables || variables.length === 0) {
      // The DLT route substitutes into a registered template; free text is not
      // deliverable on this route, so failing loudly beats sending nothing.
      return this.fail('missing_template_variables', false);
    }

    const body: Record<string, string> = {
      route: 'dlt',
      sender_id: env.FAST2SMS_SENDER_ID!,
      message: env.FAST2SMS_MESSAGE_ID!,
      variables_values: variables.join('|'),
      numbers: national,
    };

    // udf1/udf2 are documented passthrough fields returned in the delivery
    // webhook. They carry our challenge id and its HMAC — never the OTP.
    if (message.correlationId) body.udf1 = message.correlationId;
    if (message.correlationSignature) body.udf2 = message.correlationSignature;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

    try {
      const response = await fetch(`${baseUrl()}${SEND_PATH}`, {
        method: 'POST',
        headers: {
          // Documented format: the raw key, with no scheme prefix.
          Authorization: env.FAST2SMS_API_KEY!,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(body),
        signal: controller.signal,
        cache: 'no-store',
      });

      const payload = await safeJson(response);

      // A 2xx status alone is not success: Fast2SMS signals failure with
      // `return: false` in the body, so the body is the authority.
      if (!response.ok || payload?.return !== true) {
        const statusCode = numberOrNull(payload?.status_code) ?? response.status;
        const providerMessage = firstMessage(payload?.message) ?? `http_${response.status}`;
        const retryable = !PERMANENT_FAILURES.has(statusCode) && response.status >= 500;

        // Never log the key, the OTP, or the full destination number.
        log()[OPERATIONAL_ALERTS.has(statusCode) ? 'error' : 'warn']('sms.fast2sms_rejected', {
          to: maskPhone(message.to),
          httpStatus: response.status,
          statusCode,
          providerMessage,
          needsOperator: OPERATIONAL_ALERTS.has(statusCode),
        });

        return this.fail(`fast2sms_${statusCode}: ${providerMessage}`, retryable);
      }

      const requestId = typeof payload.request_id === 'string' ? payload.request_id : 'unknown';

      log().info('sms.fast2sms_accepted', {
        to: maskPhone(message.to),
        requestId,
        reference: message.reference,
      });

      // Acceptance for delivery, not handset receipt. Confirmation arrives
      // later through the delivery-report webhook or the DLR polling API.
      return { status: 'accepted', provider: this.name, messageId: requestId };
    } catch (e) {
      const aborted = e instanceof Error && e.name === 'AbortError';
      log().error('sms.fast2sms_transport_error', {
        to: maskPhone(message.to),
        reason: aborted ? 'timeout' : 'network',
      });
      // A timeout may mean the SMS was accepted but the response was lost;
      // the caller treats delivery failure as non-fatal, so the user can still
      // verify a code that did arrive.
      return this.fail(aborted ? 'timeout' : 'network_error', true);
    } finally {
      clearTimeout(timer);
    }
  }

  private fail(error: string, retryable: boolean): SmsResult {
    return { status: 'failed', provider: this.name, error, retryable };
  }
}

/**
 * Delivery-report polling.
 *
 *   GET https://www.fast2sms.com/dev/dlr/{REQUEST_ID}
 *   Authorization: <API_KEY>        (verified 11 Dec 2026)
 *
 * This is the authenticated path: unlike the webhook, the request is ours and
 * carries our API key, so the answer is trustworthy. It exists as the
 * reconciliation backstop for messages whose webhook never arrived, and as
 * the way to confirm a suspicious event.
 *
 * The documented response schema is published only as a screenshot, so the
 * parser below reads defensively and reports `unknown` rather than guessing
 * at field names. CONFIRM AGAINST A REAL RESPONSE before relying on it.
 */
export async function fetchDeliveryReport(
  providerMessageId: string
): Promise<{ ok: boolean; status?: string; raw?: unknown; error?: string }> {
  if (!env.FAST2SMS_API_KEY) return { ok: false, error: 'provider_not_configured' };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(
      `${baseUrl()}/dev/dlr/${encodeURIComponent(providerMessageId)}`,
      {
        method: 'GET',
        headers: { Authorization: env.FAST2SMS_API_KEY, Accept: 'application/json' },
        signal: controller.signal,
        cache: 'no-store',
      }
    );

    const raw = await safeJson(response);
    if (!response.ok || !raw) {
      return { ok: false, error: `http_${response.status}` };
    }
    return { ok: true, status: extractStatus(raw), raw };
  } catch (e) {
    const aborted = e instanceof Error && e.name === 'AbortError';
    return { ok: false, error: aborted ? 'timeout' : 'network_error' };
  } finally {
    clearTimeout(timer);
  }
}

/** Defensive: the published schema is an image, so several shapes are probed. */
function extractStatus(raw: unknown): string | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const o = raw as Record<string, unknown>;
  if (typeof o.status === 'string') return o.status;
  const data = Array.isArray(o.data) ? o.data[0] : o.data;
  if (data && typeof data === 'object') {
    const d = data as Record<string, unknown>;
    for (const key of ['status', 'delivery_status', 'dlr_status']) {
      if (typeof d[key] === 'string') return d[key] as string;
    }
  }
  return undefined;
}

function baseUrl(): string {
  return (env.FAST2SMS_BASE_URL ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
}

/**
 * Fast2SMS documents `numbers` as a 10-digit Indian mobile number.
 * Our identities are E.164, so +91XXXXXXXXXX is converted and everything else
 * is refused — rather than being mangled into a number that silently fails.
 */
export function toIndianNational(e164: string): string | null {
  const match = /^\+91(\d{10})$/.exec(e164.trim());
  return match ? match[1] : null;
}

async function safeJson(response: Response): Promise<Fast2SmsResponse | null> {
  try {
    return (await response.json()) as Fast2SmsResponse;
  } catch {
    // A non-JSON body (HTML error page, proxy interstitial) is a failure, not
    // a crash.
    return null;
  }
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** `message` is an array on success and a string on failure. */
function firstMessage(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0];
  return null;
}
