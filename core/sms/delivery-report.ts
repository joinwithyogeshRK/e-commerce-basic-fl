import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { requireAuthSecret } from '../config/env';

/**
 * Delivery report normalisation.
 *
 * Providers disagree about vocabulary and payload shape, so a report is
 * normalised here before it reaches anything that writes to the database.
 * The rest of the system only ever sees `NormalisedDeliveryReport`.
 */

export type DeliveryOutcome = 'delivered' | 'failed' | 'unknown';

export type NormalisedDeliveryReport = {
  provider: string;
  providerMessageId: string;
  rawStatus: string;
  outcome: DeliveryOutcome;
  statusDescription?: string;
  failureReason?: string;
  deliveryAttempt?: number;
  postAttempt?: number;
  /** Provider-reported event time — the ordering key for out-of-order events. */
  eventAt?: Date;
  /** Our correlation id, echoed back in udf1. */
  correlationId?: string;
  /** Per-message HMAC, echoed back in udf2. */
  correlationSignature?: string;
};

/**
 * Per-message correlation token.
 *
 * Fast2SMS offers NO webhook signature, HMAC, bearer token or shared secret
 * (verified against docs.fast2sms.com, 11 Dec 2026). The one lever we do
 * control is `udf1`/`udf2`: values we set when sending, which the provider
 * echoes back in the delivery report.
 *
 * So we send the challenge id in udf1 and an HMAC of it in udf2. A forged
 * report can copy a request id seen elsewhere, but cannot produce a valid
 * HMAC without `AUTH_SECRET`. This is not a substitute for a real signature —
 * it proves the *message* was ours, not that *this request* came from the
 * provider — which is why the webhook is also non-security-critical by design.
 */
export function correlationSignature(correlationId: string): string {
  return createHmac('sha256', requireAuthSecret())
    .update(`dlr:${correlationId}`)
    .digest('hex')
    .slice(0, 32);
}

export function verifyCorrelationSignature(
  correlationId: string | undefined,
  signature: string | undefined
): boolean {
  if (!correlationId || !signature) return false;
  const expected = Buffer.from(correlationSignature(correlationId));
  const actual = Buffer.from(signature);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

/**
 * Identity of a logical delivery event.
 *
 * `post_attempt` is deliberately excluded: it is the provider's retry counter
 * for the webhook POST, so it increments across retries of the SAME event.
 * Including it would make every retry look like a new event and defeat the
 * uniqueness constraint that provides idempotency.
 */
export function eventFingerprint(report: NormalisedDeliveryReport): string {
  return createHash('sha256')
    .update(
      [
        report.provider,
        report.providerMessageId,
        report.rawStatus.toLowerCase(),
        report.eventAt ? String(Math.floor(report.eventAt.getTime() / 1000)) : 'no-ts',
      ].join('|')
    )
    .digest('hex');
}

/* ------------------------------------------------------------------ *
 *  Fast2SMS
 * ------------------------------------------------------------------ */

/**
 * Standard Fast2SMS webhook payload (24 fields, verified 11 Dec 2026).
 * Only `delivered` and `failed` are documented status values; anything else
 * is mapped to `unknown` rather than guessed at.
 */
export function parseFast2SmsReport(
  payload: Record<string, unknown>
): NormalisedDeliveryReport | null {
  const providerMessageId = str(payload.request_id);
  const rawStatus = str(payload.status);
  if (!providerMessageId || !rawStatus) return null;

  const normalised = rawStatus.trim().toLowerCase();
  const outcome: DeliveryOutcome =
    normalised === 'delivered' ? 'delivered' : normalised === 'failed' ? 'failed' : 'unknown';

  return {
    provider: 'fast2sms',
    providerMessageId,
    rawStatus,
    outcome,
    statusDescription: str(payload.status_description) ?? str(payload.description),
    failureReason: outcome === 'failed' ? str(payload.failure_reason) : undefined,
    deliveryAttempt: int(payload.delivery_attempt),
    postAttempt: int(payload.post_attempt),
    eventAt:
      epoch(payload.delivery_timestamp) ??
      epoch(payload.sent_timestamp) ??
      undefined,
    correlationId: str(payload.udf1),
    correlationSignature: str(payload.udf2),
  };
}

/**
 * Scrubbed copy of the event kept for forensics.
 *
 * Only the documented fields are retained, so an attacker cannot smuggle
 * unbounded data into our storage by adding keys to a forged payload. The
 * recipient number is dropped — the challenge row already has it, and the
 * report table does not need a second copy of personal data.
 */
const RETAINED_FIELDS = [
  'request_id',
  'route',
  'sender_id',
  'status',
  'status_description',
  'failure_reason',
  'description',
  'delivery_attempt',
  'post_attempt',
  'sent_timestamp',
  'delivery_timestamp',
  'sms_count',
  'character_count',
  'webhook_type',
] as const;

export function scrubPayload(payload: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of RETAINED_FIELDS) {
    const value = payload[key];
    if (value === undefined || value === null) continue;
    out[key] = typeof value === 'string' ? value.slice(0, 300) : value;
  }
  return out;
}

const str = (v: unknown): string | undefined =>
  typeof v === 'string' && v.trim() ? v.trim() : typeof v === 'number' ? String(v) : undefined;

const int = (v: unknown): number | undefined => {
  const n = typeof v === 'string' ? Number.parseInt(v, 10) : typeof v === 'number' ? v : NaN;
  return Number.isFinite(n) ? n : undefined;
};

const epoch = (v: unknown): Date | undefined => {
  const n = int(v);
  if (!n) return undefined;
  // Fast2SMS sends seconds; tolerate milliseconds defensively.
  const ms = n > 1e12 ? n : n * 1000;
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? undefined : d;
};
