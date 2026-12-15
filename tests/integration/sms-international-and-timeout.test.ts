import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { db, ensureRoles, resetDatabase, teardown } from '../helpers/db';
import { installRecordingSms, restoreSmsProvider } from '../helpers/sms';
import { setSmsProvider } from '@/core/sms';
import { Fast2SmsProvider } from '@/core/sms/fast2sms-provider';
import { requestOtp, verifyOtp } from '@/modules/identity/otp-service';
import { otpChallenges, phoneIdentities } from '@/core/db/schema';

const INDIA = '+919876543210';
const UK = '+447712345678';
const US = '+14155552671';

describe('international destinations and provider timeouts', () => {
  beforeEach(async () => {
    await resetDatabase();
    await ensureRoles();
  });
  afterEach(() => {
    restoreSmsProvider();
    vi.unstubAllGlobals();
  });
  afterAll(async () => teardown());

  /* ---------------- international ---------------- */

  it('refuses to deliver to a non-Indian number instead of truncating it', async () => {
    // fetch is stubbed to succeed; the adapter must still refuse before
    // calling out, so a mangled number can never reach the carrier.
    const fetchSpy = vi.fn(async () =>
      new Response(JSON.stringify({ return: true, request_id: 'r', message: ['ok'] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    );
    vi.stubGlobal('fetch', fetchSpy);
    setSmsProvider(new Fast2SmsProvider());

    // Refuses now (item 7) — the recording assertions below are what this
    // test is about and are unchanged.
    await expect(requestOtp({ phone: UK })).rejects.toMatchObject({
      code: 'DEPENDENCY_UNAVAILABLE',
    });

    const [row] = await db().select().from(otpChallenges).where(eq(otpChallenges.phoneE164, UK));
    expect(row.deliveryStatus).toBe('failed');
    expect(row.deliveryFailureReason).toContain('unsupported_destination_country');

    // No request was made, and the number was stored intact in E.164.
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(row.phoneE164).toBe(UK);
    expect(row.phoneE164).not.toBe('7712345678');
  });

  it.each([UK, US])('never silently converts %s into a 10-digit number', async (phone) => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    setSmsProvider(new Fast2SmsProvider());

    // The refusal is incidental here; what this asserts is that the stored
    // number is never mangled and the carrier is never called.
    await requestOtp({ phone }).catch(() => {});
    const [row] = await db().select().from(otpChallenges).where(eq(otpChallenges.phoneE164, phone));

    expect(row.phoneE164).toBe(phone);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('still delivers to an Indian number through the same adapter', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(JSON.stringify({ return: true, request_id: 'req_ok', message: ['sent'] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      )
    );
    setSmsProvider(new Fast2SmsProvider());

    await requestOtp({ phone: INDIA });
    const [row] = await db().select().from(otpChallenges).where(eq(otpChallenges.phoneE164, INDIA));

    expect(row.deliveryStatus).toBe('provider_accepted');
    expect(row.providerMessageId).toBe('req_ok');
  });

  it('sends the correlation fields the delivery webhook echoes back', async () => {
    const fetchSpy = vi.fn(async () =>
      new Response(JSON.stringify({ return: true, request_id: 'req_ok', message: ['sent'] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    );
    vi.stubGlobal('fetch', fetchSpy);
    setSmsProvider(new Fast2SmsProvider());

    await requestOtp({ phone: INDIA });
    const [row] = await db().select().from(otpChallenges).where(eq(otpChallenges.phoneE164, INDIA));
    const sent = JSON.parse((fetchSpy.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);

    expect(sent.udf1).toBe(row.id);
    expect(sent.udf2).toMatch(/^[0-9a-f]{32}$/);
    // The OTP must never travel in a tracking field.
    expect(sent.udf1).not.toMatch(/^\d{6}$/);
    expect(sent.udf2).not.toMatch(/^\d{6}$/);
  });

  /* ---------------- timeout ---------------- */

  it('records a provider timeout as a delivery failure, not a crash', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        const e = new Error('aborted');
        e.name = 'AbortError';
        throw e;
      })
    );
    setSmsProvider(new Fast2SmsProvider());

    // Not a crash, and no longer a false success: the caller is told the
    // code could not be sent, and the failure is still recorded below.
    await expect(requestOtp({ phone: INDIA })).rejects.toMatchObject({
      code: 'DEPENDENCY_UNAVAILABLE',
    });

    const [row] = await db().select().from(otpChallenges).where(eq(otpChallenges.phoneE164, INDIA));
    expect(row.deliveryStatus).toBe('failed');
    expect(row.deliveryFailureReason).toContain('timeout');
  });

  it('a timeout does not prevent verifying a code the customer did receive', async () => {
    // The challenge is valid regardless of what happened on the delivery path.
    const sms = installRecordingSms();
    await requestOtp({ phone: INDIA });
    const code = sms.lastCode()!;

    await db()
      .update(otpChallenges)
      .set({ deliveryStatus: 'failed', deliveryFailureReason: 'timeout' })
      .where(eq(otpChallenges.phoneE164, INDIA));

    const result = await verifyOtp({ phone: INDIA, code });
    expect(result.userId).toBeTruthy();
    expect(await db().select().from(phoneIdentities)).toHaveLength(1);
  });
});
