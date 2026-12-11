import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { NextRequest } from 'next/server';
import { db, ensureRoles, resetDatabase, teardown } from '../helpers/db';
import { installRecordingSms, restoreSmsProvider, type RecordingSmsProvider } from '../helpers/sms';
import { requestOtp } from '@/modules/identity/otp-service';
import { otpChallenges, smsDeliveryReports } from '@/core/db/schema';
import { POST } from '@/app/api/v1/webhooks/sms/fast2sms/[token]/route';

const TOKEN = 'test_webhook_token_0123456789abcdef';
const PHONE = '+919876543210';
let sms: RecordingSmsProvider;

function body(over: Record<string, unknown> = {}) {
  return {
    request_id: 'req_abc123',
    status: 'delivered',
    status_description: 'Delivered successfully',
    delivery_timestamp: 1_800_000_060,
    post_attempt: 1,
    mobile: '9876543210',
    ...over,
  };
}

function post(
  token: string,
  payload: Record<string, unknown> | string,
  contentType = 'application/json'
) {
  const req = new NextRequest('https://atlas.test/api/v1/webhooks/sms/fast2sms/' + token, {
    method: 'POST',
    headers: { 'content-type': contentType, 'x-forwarded-for': '203.0.113.44' },
    body: typeof payload === 'string' ? payload : JSON.stringify(payload),
  });
  return POST(req, { params: Promise.resolve({ token }) });
}

async function issue() {
  sms.reset();
  await requestOtp({ phone: PHONE });
  const [row] = await db().select().from(otpChallenges).where(eq(otpChallenges.phoneE164, PHONE));
  return row;
}

describe('Fast2SMS delivery webhook endpoint', () => {
  beforeEach(async () => {
    await resetDatabase();
    await ensureRoles();
    sms = installRecordingSms();
  });
  afterEach(() => restoreSmsProvider());
  afterAll(async () => teardown());

  /* ---------------- authenticity ---------------- */

  it('rejects a forged request with the wrong token', async () => {
    const challenge = await issue();
    const res = await post('wrong_token_wrong_token_wrong_tok', body({ request_id: challenge.providerMessageId }));

    // 404, not 401: a prober should not learn the path exists.
    expect(res.status).toBe(404);
    expect(await db().select().from(smsDeliveryReports)).toHaveLength(0);

    const [after] = await db().select().from(otpChallenges).where(eq(otpChallenges.id, challenge.id));
    expect(after.deliveryStatus).toBe('provider_accepted');
  });

  it('rejects an empty token', async () => {
    expect((await post('', body())).status).toBe(404);
  });

  it('rejects a token of the right length but wrong value', async () => {
    const forged = 'X'.repeat(TOKEN.length);
    expect(forged.length).toBe(TOKEN.length);
    expect((await post(forged, body())).status).toBe(404);
  });

  it('accepts a request bearing the correct token', async () => {
    const challenge = await issue();
    const res = await post(TOKEN, body({ request_id: challenge.providerMessageId }));

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, applied: true, duplicate: false });

    const [after] = await db().select().from(otpChallenges).where(eq(otpChallenges.id, challenge.id));
    expect(after.deliveryStatus).toBe('delivered');
  });

  /* ---------------- payload handling ---------------- */

  it('accepts a form-encoded body, which the dashboard can also be set to send', async () => {
    const challenge = await issue();
    const form = new URLSearchParams({
      request_id: challenge.providerMessageId!,
      status: 'delivered',
      delivery_timestamp: '1800000060',
    }).toString();

    const res = await post(TOKEN, form, 'application/x-www-form-urlencoded');
    expect(res.status).toBe(200);

    const [after] = await db().select().from(otpChallenges).where(eq(otpChallenges.id, challenge.id));
    expect(after.deliveryStatus).toBe('delivered');
  });

  it('rejects an unparseable body without crashing', async () => {
    const res = await post(TOKEN, 'not json at all {{{', 'application/json');
    expect(res.status).toBe(400);
  });

  it('rejects a payload missing request_id', async () => {
    const res = await post(TOKEN, { status: 'delivered' });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: 'missing_request_id_or_status' });
  });

  /* ---------------- retry semantics ---------------- */

  it('returns 200 for a duplicate so the provider stops retrying', async () => {
    const challenge = await issue();
    const p = body({ request_id: challenge.providerMessageId });

    const first = await post(TOKEN, p);
    const second = await post(TOKEN, { ...p, post_attempt: 2 });

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(await second.json()).toMatchObject({ duplicate: true });
    expect(await db().select().from(smsDeliveryReports)).toHaveLength(1);
  });

  it('returns 200 for an unknown request id rather than inviting retries', async () => {
    const res = await post(TOKEN, body({ request_id: 'req_never_seen' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ applied: false });

    const [stored] = await db().select().from(smsDeliveryReports);
    expect(stored.challengeId).toBeNull();
    expect(stored.ignoredReason).toBe('unknown_request_id');
    expect(stored.sourceIp).toBe('203.0.113.44');
  });
});
