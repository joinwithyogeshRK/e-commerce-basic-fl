import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { db, ensureRoles, resetDatabase, teardown } from '../helpers/db';
import { installRecordingSms, restoreSmsProvider, type RecordingSmsProvider } from '../helpers/sms';
import { requestOtp, verifyOtp } from '@/modules/identity/otp-service';
import {
  deliveryHealthSummary,
  expireUnreportedDeliveries,
  ingestDeliveryReport,
} from '@/modules/identity/sms-delivery-service';
import {
  correlationSignature,
  parseFast2SmsReport,
} from '@/core/sms/delivery-report';
import { otpChallenges, smsDeliveryReports } from '@/core/db/schema';

const PHONE = '+919876543210';
let sms: RecordingSmsProvider;

/** Builds a Fast2SMS Standard webhook payload (verified field names). */
function payload(over: Record<string, unknown> = {}) {
  return {
    request_id: 'req_abc123',
    route: 'dlt',
    sender_id: 'FSTSMS',
    delivery_attempt: 1,
    character_count: 120,
    mobile: '9876543210',
    status: 'delivered',
    status_description: 'Delivered successfully',
    udf1: '',
    udf2: '',
    udf3: '',
    sent_timestamp: 1_800_000_000,
    delivery_timestamp: 1_800_000_060,
    failure_reason: 'Delivered successfully',
    description: 'Delivered successfully',
    post_attempt: 1,
    webhook_type: 'status_update',
    ...over,
  };
}

async function issueChallenge(): Promise<{ challengeId: string; requestId: string }> {
  sms.reset();
  await requestOtp({ phone: PHONE, ip: '203.0.113.5' });
  const [row] = await db().select().from(otpChallenges).where(eq(otpChallenges.phoneE164, PHONE));
  return { challengeId: row.id, requestId: row.providerMessageId! };
}

async function readChallenge(id: string) {
  const [row] = await db().select().from(otpChallenges).where(eq(otpChallenges.id, id));
  return row;
}

describe('SMS delivery reports', () => {
  beforeEach(async () => {
    await resetDatabase();
    await ensureRoles();
    sms = installRecordingSms();
  });
  afterEach(() => restoreSmsProvider());
  afterAll(async () => teardown());

  /* ---------------- status vocabulary ---------------- */

  it('records provider acceptance as provider_accepted, never delivered', async () => {
    const { challengeId } = await issueChallenge();
    const row = await readChallenge(challengeId);

    // The gateway took the request. Nobody has received anything yet.
    expect(row.deliveryStatus).toBe('provider_accepted');
    expect(row.providerAcceptedAt).not.toBeNull();
    expect(row.deliveredAt).toBeNull();
  });

  it('records a provider rejection as failed with a reason', async () => {
    sms.reset();
    sms.mode = 'fail';
    // Refuses the caller now (item 7); this test is about what gets written.
    await requestOtp({ phone: PHONE }).catch(() => {});
    const [row] = await db().select().from(otpChallenges).where(eq(otpChallenges.phoneE164, PHONE));

    expect(row.deliveryStatus).toBe('failed');
    expect(row.deliveryFailureReason).toContain('carrier_rejected');
    expect(row.providerMessageId).toBeNull();
  });

  /* ---------------- happy path ---------------- */

  it('marks delivered only when a report says so', async () => {
    const { challengeId, requestId } = await issueChallenge();

    const outcome = await ingestDeliveryReport(
      parseFast2SmsReport(payload({ request_id: requestId }))!,
      { sourceIp: '203.0.113.9' }
    );

    expect(outcome).toMatchObject({ accepted: true, applied: true, matched: true });
    const row = await readChallenge(challengeId);
    expect(row.deliveryStatus).toBe('delivered');
    expect(row.deliveredAt).not.toBeNull();
  });

  it('applies a failed report with its failure reason', async () => {
    const { challengeId, requestId } = await issueChallenge();
    await ingestDeliveryReport(
      parseFast2SmsReport(
        payload({ request_id: requestId, status: 'failed', failure_reason: 'DND_BLOCKED' })
      )!
    );

    const row = await readChallenge(challengeId);
    expect(row.deliveryStatus).toBe('failed');
    expect(row.deliveryFailureReason).toBe('DND_BLOCKED');
    expect(row.deliveredAt).toBeNull();
  });

  /* ---------------- duplicates ---------------- */

  it('is idempotent across provider retries of the same event', async () => {
    const { challengeId, requestId } = await issueChallenge();
    const base = payload({ request_id: requestId });

    const first = await ingestDeliveryReport(parseFast2SmsReport(base)!);
    // A retry increments post_attempt but is the same logical event.
    const retry = await ingestDeliveryReport(parseFast2SmsReport({ ...base, post_attempt: 2 })!);
    const retry2 = await ingestDeliveryReport(parseFast2SmsReport({ ...base, post_attempt: 3 })!);

    expect(first.duplicate).toBe(false);
    expect(retry.duplicate).toBe(true);
    expect(retry2.duplicate).toBe(true);

    // Exactly one stored event, one state transition.
    expect(await db().select().from(smsDeliveryReports)).toHaveLength(1);
    expect((await readChallenge(challengeId)).deliveryStatus).toBe('delivered');
  });

  it('survives concurrent duplicate deliveries of the same event', async () => {
    const { requestId } = await issueChallenge();
    const report = parseFast2SmsReport(payload({ request_id: requestId }))!;

    const results = await Promise.all(
      Array.from({ length: 5 }, () => ingestDeliveryReport(report))
    );

    expect(results.filter((r) => !r.duplicate)).toHaveLength(1);
    expect(await db().select().from(smsDeliveryReports)).toHaveLength(1);
  });

  /* ---------------- ordering ---------------- */

  it('ignores a late-arriving older event', async () => {
    const { challengeId, requestId } = await issueChallenge();

    // Newer "delivered" lands first.
    await ingestDeliveryReport(
      parseFast2SmsReport(payload({ request_id: requestId, delivery_timestamp: 1_800_000_120 }))!
    );
    // Older "failed" arrives afterwards — it must not overwrite the newer truth.
    const late = await ingestDeliveryReport(
      parseFast2SmsReport(
        payload({ request_id: requestId, status: 'failed', delivery_timestamp: 1_800_000_010 })
      )!
    );

    expect(late.applied).toBe(false);
    expect(late.reason).toBe('stale_event');
    expect((await readChallenge(challengeId)).deliveryStatus).toBe('delivered');
  });

  it('applies a genuinely newer event that supersedes an earlier one', async () => {
    const { challengeId, requestId } = await issueChallenge();
    await ingestDeliveryReport(
      parseFast2SmsReport(
        payload({ request_id: requestId, status: 'failed', delivery_timestamp: 1_800_000_010 })
      )!
    );
    await ingestDeliveryReport(
      parseFast2SmsReport(payload({ request_id: requestId, delivery_timestamp: 1_800_000_200 }))!
    );

    expect((await readChallenge(challengeId)).deliveryStatus).toBe('delivered');
  });

  /* ---------------- forgery and unknown ids ---------------- */

  it('records an unknown request id without touching any challenge', async () => {
    const { challengeId } = await issueChallenge();

    const outcome = await ingestDeliveryReport(
      parseFast2SmsReport(payload({ request_id: 'req_does_not_exist' }))!,
      { sourceIp: '198.51.100.7' }
    );

    expect(outcome).toMatchObject({ accepted: true, matched: false, applied: false });
    expect(outcome.reason).toBe('unknown_request_id');

    const [stored] = await db().select().from(smsDeliveryReports);
    expect(stored.challengeId).toBeNull();
    expect(stored.applied).toBe(false);
    // The real challenge is untouched.
    expect((await readChallenge(challengeId)).deliveryStatus).toBe('provider_accepted');
  });

  it('flags an event with no valid correlation HMAC as unauthenticated', async () => {
    const { requestId } = await issueChallenge();
    const outcome = await ingestDeliveryReport(
      parseFast2SmsReport(payload({ request_id: requestId, udf1: 'anything', udf2: 'forged' }))!
    );
    expect(outcome.authenticated).toBe(false);
    const [stored] = await db().select().from(smsDeliveryReports);
    expect(stored.authenticated).toBe(false);
  });

  it('accepts a valid correlation HMAC as authenticated', async () => {
    const { challengeId, requestId } = await issueChallenge();
    const outcome = await ingestDeliveryReport(
      parseFast2SmsReport(
        payload({
          request_id: requestId,
          udf1: challengeId,
          udf2: correlationSignature(challengeId),
        })
      )!
    );
    expect(outcome.authenticated).toBe(true);
    expect(outcome.applied).toBe(true);
  });

  it('refuses to apply an event whose udf1 names a different challenge', async () => {
    const { challengeId, requestId } = await issueChallenge();
    const outcome = await ingestDeliveryReport(
      parseFast2SmsReport(
        payload({ request_id: requestId, udf1: '00000000-0000-7000-8000-000000000000' })
      )!
    );

    expect(outcome.applied).toBe(false);
    expect(outcome.reason).toBe('correlation_mismatch');
    expect((await readChallenge(challengeId)).deliveryStatus).toBe('provider_accepted');
  });

  /* ---------------- containment ---------------- */

  it('can never influence authentication', async () => {
    const { challengeId, requestId } = await issueChallenge();
    const code = sms.lastCode()!;
    const before = await readChallenge(challengeId);

    // Throw every shape of forged report at it, including fields that would
    // be catastrophic if the ingest path respected them.
    for (const forged of [
      payload({ request_id: requestId, status: 'delivered' }),
      payload({ request_id: requestId, status: 'failed' }),
      payload({ request_id: requestId, consumed_at: null, attempts: 0, expires_at: '2099-01-01' }),
    ]) {
      await ingestDeliveryReport(parseFast2SmsReport(forged)!);
    }

    const after = await readChallenge(challengeId);
    // Security-relevant columns are untouched.
    expect(after.consumedAt).toEqual(before.consumedAt);
    expect(after.attempts).toBe(before.attempts);
    expect(after.lockedAt).toEqual(before.lockedAt);
    expect(after.expiresAt).toEqual(before.expiresAt);
    expect(after.codeHash).toBe(before.codeHash);

    // And the OTP still behaves exactly as it did.
    await expect(verifyOtp({ phone: PHONE, code })).resolves.toBeTruthy();
  });

  it('stores no OTP value in a delivery report', async () => {
    const { requestId } = await issueChallenge();
    const code = sms.lastCode()!;
    await ingestDeliveryReport(parseFast2SmsReport(payload({ request_id: requestId }))!, {
      rawPayload: payload({ request_id: requestId, leaked_otp: code }),
    });

    const rows = await db().select().from(smsDeliveryReports);
    expect(JSON.stringify(rows)).not.toContain(code);
    // Unknown keys are dropped rather than persisted verbatim.
    expect(JSON.stringify(rows)).not.toContain('leaked_otp');
  });

  /* ---------------- unreported sweeper ---------------- */

  it('retires accepted messages that never produced a report', async () => {
    const { challengeId } = await issueChallenge();
    await db()
      .update(otpChallenges)
      .set({ createdAt: new Date(Date.now() - 60 * 60_000) })
      .where(eq(otpChallenges.id, challengeId));

    const retired = await expireUnreportedDeliveries(30 * 60_000);
    expect(retired).toBe(1);
    expect((await readChallenge(challengeId)).deliveryStatus).toBe('unknown');
  });

  it('does not retire a message still inside the DLR window', async () => {
    await issueChallenge();
    expect(await expireUnreportedDeliveries(30 * 60_000)).toBe(0);
  });

  it('does not retire a message that was already reported', async () => {
    const { challengeId, requestId } = await issueChallenge();
    await ingestDeliveryReport(parseFast2SmsReport(payload({ request_id: requestId }))!);
    await db()
      .update(otpChallenges)
      .set({ createdAt: new Date(Date.now() - 60 * 60_000) })
      .where(eq(otpChallenges.id, challengeId));

    expect(await expireUnreportedDeliveries(30 * 60_000)).toBe(0);
    expect((await readChallenge(challengeId)).deliveryStatus).toBe('delivered');
  });

  it('summarises delivery health by status', async () => {
    await issueChallenge();
    const summary = await deliveryHealthSummary();
    expect(summary.provider_accepted).toBe(1);
    expect(summary.delivered ?? 0).toBe(0);
  });

  /* ---------------- parsing ---------------- */

  it('rejects a payload missing the fields it is keyed on', () => {
    expect(parseFast2SmsReport({ status: 'delivered' })).toBeNull();
    expect(parseFast2SmsReport({ request_id: 'x' })).toBeNull();
  });

  it('maps an undocumented status to unknown rather than guessing', async () => {
    const { challengeId, requestId } = await issueChallenge();
    const report = parseFast2SmsReport(payload({ request_id: requestId, status: 'WEIRD_STATE' }))!;
    expect(report.outcome).toBe('unknown');

    const outcome = await ingestDeliveryReport(report);
    expect(outcome.applied).toBe(false);
    expect(outcome.reason).toBe('unrecognised_status');
    expect((await readChallenge(challengeId)).deliveryStatus).toBe('provider_accepted');
  });
});
