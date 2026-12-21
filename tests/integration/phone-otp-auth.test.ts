import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { desc, eq } from 'drizzle-orm';
import { db, ensureRoles, resetDatabase, teardown } from '../helpers/db';
import { installRecordingSms, restoreSmsProvider, type RecordingSmsProvider } from '../helpers/sms';
import { requestOtp, verifyOtp, purgeExpiredOtpChallenges } from '@/modules/identity/otp-service';
import { authEvents, otpChallenges, phoneIdentities, sessions, userRoles, roles, users } from '@/core/db/schema';
import { resolveSession } from '@/core/security/session';

const PHONE = '+919876543210';
const OTHER = '+919812345678';

let sms: RecordingSmsProvider;

/** Issues a challenge and returns the code that would have been texted. */
async function issueCode(phone = PHONE): Promise<string> {
  sms.reset();
  const result = await requestOtp({ phone, ip: '203.0.113.10' });
  const code = sms.lastCode() ?? result.devCode;
  if (!code) throw new Error('no OTP was produced');
  return code;
}

/** Bypasses the resend cooldown for tests that need a second challenge. */
async function clearCooldown(phone = PHONE) {
  await db()
    .update(otpChallenges)
    .set({ createdAt: new Date(Date.now() - 10 * 60_000) })
    .where(eq(otpChallenges.phoneE164, phone));
}

describe('phone + OTP authentication', () => {
  beforeEach(async () => {
    await resetDatabase();
    await ensureRoles();
    sms = installRecordingSms();
  });

  afterEach(() => {
    restoreSmsProvider();
  });

  afterAll(async () => {
    await teardown();
  });

  /* ---------------- happy path ---------------- */

  it('provisions an account on first verification and issues a session', async () => {
    const code = await issueCode();
    const result = await verifyOtp({ phone: PHONE, code, ip: '203.0.113.10' });

    expect(result.isNewAccount).toBe(true);
    expect(result.roles).toEqual(['customer']);

    const principal = await resolveSession(result.session.token);
    expect(principal?.userId).toBe(result.userId);
    expect(principal?.phoneE164).toBe(PHONE);

    const [identity] = await db()
      .select()
      .from(phoneIdentities)
      .where(eq(phoneIdentities.phoneE164, PHONE));
    expect(identity.verifiedAt).not.toBeNull();
    expect(identity.isPrimary).toBe(true);
  });

  it('never stores the OTP in plaintext', async () => {
    const code = await issueCode();
    const [challenge] = await db()
      .select()
      .from(otpChallenges)
      .where(eq(otpChallenges.phoneE164, PHONE));

    expect(challenge.codeHash).not.toBe(code);
    expect(challenge.codeHash).not.toContain(code);
    expect(challenge.codeHash).toMatch(/^[0-9a-f]{64}$/);
  });

  /* ---------------- expiry ---------------- */

  it('refuses an expired OTP', async () => {
    const code = await issueCode();
    await db()
      .update(otpChallenges)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(otpChallenges.phoneE164, PHONE));

    await expect(verifyOtp({ phone: PHONE, code })).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
    });
    expect(await db().select().from(users)).toHaveLength(0);
  });

  it('locks an expired challenge so it cannot be revived', async () => {
    const code = await issueCode();
    await db()
      .update(otpChallenges)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(otpChallenges.phoneE164, PHONE));

    await expect(verifyOtp({ phone: PHONE, code })).rejects.toThrow();

    const [challenge] = await db().select().from(otpChallenges);
    expect(challenge.lockedAt).not.toBeNull();
  });

  /* ---------------- reuse ---------------- */

  it('refuses to reuse a consumed OTP', async () => {
    const code = await issueCode();
    await verifyOtp({ phone: PHONE, code });

    await expect(verifyOtp({ phone: PHONE, code })).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
    });

    // Exactly one account, one session.
    expect(await db().select().from(users)).toHaveLength(1);
    expect(await db().select().from(sessions)).toHaveLength(1);
  });

  it('invalidates the previous code when a new one is requested', async () => {
    const first = await issueCode();
    await clearCooldown();
    const second = await issueCode();
    expect(first).not.toBe(second);

    await expect(verifyOtp({ phone: PHONE, code: first })).rejects.toThrow();
    const ok = await verifyOtp({ phone: PHONE, code: second });
    expect(ok.userId).toBeTruthy();
  });

  /* ---------------- concurrency ---------------- */

  it('lets only ONE of several simultaneous verifications of the same code succeed', async () => {
    const code = await issueCode();

    const results = await Promise.allSettled(
      Array.from({ length: 6 }, () => verifyOtp({ phone: PHONE, code }))
    );

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    expect(fulfilled).toHaveLength(1);

    // One account, one session — no duplicate provisioning, no extra sessions.
    expect(await db().select().from(users)).toHaveLength(1);
    expect(await db().select().from(sessions)).toHaveLength(1);
  });

  it('creates exactly one account when a brand-new number is verified concurrently', async () => {
    // Two separate valid challenges for the same unseen number, verified at
    // the same instant. The UNIQUE constraint on phone_e164 must arbitrate.
    const codeA = await issueCode();
    await clearCooldown();
    const codeB = await issueCode();

    const results = await Promise.allSettled([
      verifyOtp({ phone: PHONE, code: codeB }),
      verifyOtp({ phone: PHONE, code: codeA }),
    ]);

    const ok = results.filter((r) => r.status === 'fulfilled');
    expect(ok.length).toBeGreaterThanOrEqual(1);

    expect(await db().select().from(users)).toHaveLength(1);
    expect(await db().select().from(phoneIdentities)).toHaveLength(1);
  });

  it('reuses the existing account on a second sign-in', async () => {
    const first = await issueCode();
    const a = await verifyOtp({ phone: PHONE, code: first });

    await clearCooldown();
    const second = await issueCode();
    const b = await verifyOtp({ phone: PHONE, code: second });

    expect(b.userId).toBe(a.userId);
    expect(b.isNewAccount).toBe(false);
    expect(await db().select().from(users)).toHaveLength(1);
  });

  /* ---------------- brute force ---------------- */

  it('locks the challenge after the attempt ceiling and ignores the real code afterwards', async () => {
    const code = await issueCode();

    for (let i = 0; i < 5; i++) {
      await expect(verifyOtp({ phone: PHONE, code: '000001' })).rejects.toThrow();
    }

    const [challenge] = await db().select().from(otpChallenges);
    expect(challenge.attempts).toBe(5);
    expect(challenge.lockedAt).not.toBeNull();

    // Even the correct code must now fail.
    await expect(verifyOtp({ phone: PHONE, code })).rejects.toThrow();
    expect(await db().select().from(users)).toHaveLength(0);
  });

  it('gives the same error for a wrong code and an unknown challenge', async () => {
    await issueCode();
    const wrong = await verifyOtp({ phone: PHONE, code: '000002' }).catch((e) => e);
    const none = await verifyOtp({ phone: OTHER, code: '000002' }).catch((e) => e);
    // Identical message: the endpoint must not reveal whether a challenge or
    // an account exists for a number.
    expect(wrong.message).toBe(none.message);
    expect(wrong.code).toBe(none.code);
  });

  /* ---------------- resend cooldown ---------------- */

  it('enforces a resend cooldown', async () => {
    await issueCode();
    await expect(requestOtp({ phone: PHONE })).rejects.toMatchObject({ code: 'RATE_LIMITED' });
  });

  it('allows a resend once the cooldown has elapsed', async () => {
    await issueCode();
    await clearCooldown();
    await expect(requestOtp({ phone: PHONE })).resolves.toBeTruthy();
  });

  /* ---------------- session lifecycle ---------------- */

  it('rotates sessions: re-authenticating revokes every earlier session', async () => {
    const c1 = await issueCode();
    const first = await verifyOtp({ phone: PHONE, code: c1 });
    expect(await resolveSession(first.session.token)).not.toBeNull();

    await clearCooldown();
    const c2 = await issueCode();
    const second = await verifyOtp({ phone: PHONE, code: c2 });

    // The old token must be dead; the new one alive.
    expect(await resolveSession(first.session.token)).toBeNull();
    expect(await resolveSession(second.session.token)).not.toBeNull();
  });

  it('rejects a session once it is revoked', async () => {
    const code = await issueCode();
    const result = await verifyOtp({ phone: PHONE, code });

    await db()
      .update(sessions)
      .set({ revokedAt: new Date() })
      .where(eq(sessions.id, result.session.sessionId));

    expect(await resolveSession(result.session.token)).toBeNull();
  });

  it('rejects a session once it has expired', async () => {
    const code = await issueCode();
    const result = await verifyOtp({ phone: PHONE, code });

    await db()
      .update(sessions)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(sessions.id, result.session.sessionId));

    expect(await resolveSession(result.session.token)).toBeNull();
  });

  it('stores only a digest of the session token', async () => {
    const code = await issueCode();
    const result = await verifyOtp({ phone: PHONE, code });
    const [row] = await db().select().from(sessions);
    expect(row.tokenHash).not.toBe(result.session.token);
    expect(row.tokenHash).toMatch(/^[0-9a-f]{64}$/);
  });

  /* ---------------- authorisation ---------------- */

  it('grants a new account the customer role and nothing more', async () => {
    const code = await issueCode();
    const result = await verifyOtp({ phone: PHONE, code });

    const granted = await db()
      .select({ key: roles.key })
      .from(userRoles)
      .innerJoin(roles, eq(roles.id, userRoles.roleId))
      .where(eq(userRoles.userId, result.userId));

    expect(granted.map((g) => g.key)).toEqual(['customer']);

    const principal = await resolveSession(result.session.token);
    // A customer cannot hold any administrative or seller permission, so there
    // is no path by which they could grant themselves one.
    expect(principal?.permissions.has('admin:user.write_any')).toBe(false);
    expect(principal?.permissions.has('catalog:product.write')).toBe(false);
  });

  /* ---------------- delivery independence ---------------- */

  /**
   * These two previously asserted that a failed send still returned a result.
   * That was the behaviour, and it was the bug: the caller got
   * `200 {"ok":true, expiresInSeconds: 300}` and waited for a code that was
   * never sent. They are rewritten to assert the refusal, and the one
   * invariant worth keeping from the old pair — verification does not depend
   * on the delivery path — is kept below, because a provider `failed` can be
   * a false negative.
   *
   * Driven by a provider stub that fails, never by mock mode, so these keep
   * testing something the day Fast2SMS credentials arrive. A real outage
   * produces the same `status: 'failed'`.
   */

  it('refuses the request when the provider rejects the send', async () => {
    sms.reset();
    sms.mode = 'fail';

    await expect(requestOtp({ phone: PHONE })).rejects.toMatchObject({
      code: 'DEPENDENCY_UNAVAILABLE',
    });
  });

  it('issues a fixed code without calling the provider at all', async () => {
    // A fixed code is a standing secret the holder of the number already
    // knows, so there is nothing to deliver. Sending it anyway was a real
    // bug: the mock adapter refuses in production by design, which turned
    // every break-glass sign-in into a 503 for a code the caller could
    // already have typed. The provider is set to fail here precisely to
    // prove it is never consulted.
    sms.reset();
    sms.mode = 'fail';
    process.env.DEV_FIXED_OTPS = `${PHONE}:486886`;

    try {
      const result = await requestOtp({ phone: PHONE });
      expect(result).toBeTruthy();
      expect(sms.sent).toHaveLength(0);

      // And the code still works, which is the point of issuing it.
      const verified = await verifyOtp({ phone: PHONE, code: '486886' });
      expect(verified.userId).toBeTruthy();
    } finally {
      delete process.env.DEV_FIXED_OTPS;
    }
  });

  it('refuses when the provider throws, rather than failing as an internal error', async () => {
    sms.reset();
    sms.mode = 'throw';

    // `sendSms` converts a thrown provider into `status: 'failed'`, so both
    // failure modes must reach the customer as the same honest refusal — not
    // as a 500.
    await expect(requestOtp({ phone: PHONE })).rejects.toMatchObject({
      code: 'DEPENDENCY_UNAVAILABLE',
    });
  });

  it('tells the customer nothing about why delivery failed', async () => {
    sms.reset();
    sms.mode = 'fail';

    const error = await requestOtp({ phone: PHONE }).catch((e) => e);

    // 'carrier_rejected' is the stub's reason. A real one would name our
    // provider or configuration; neither belongs in an unauthenticated
    // response.
    expect(error.message).toBe('We could not send a code right now. Please try again shortly.');
    expect(JSON.stringify(error)).not.toContain('carrier_rejected');
  });

  it('still records the full forensic trail for the failed send', async () => {
    sms.reset();
    sms.mode = 'fail';
    await requestOtp({ phone: PHONE, ip: '203.0.113.10' }).catch(() => {});

    // Reporting the failure must not come at the cost of recording it: this
    // row and this event are the only way to see a delivery outage.
    const [challenge] = await db().select().from(otpChallenges);
    expect(challenge.deliveryStatus).toBe('failed');
    expect(challenge.deliveryFailureReason).toBe('carrier_rejected');
    expect(challenge.deliveryFailedAt).toBeInstanceOf(Date);

    const events = await db().select().from(authEvents);
    const failure = events.find((e) => e.eventType === 'otp_send_failed');
    expect(failure).toBeDefined();
    expect(failure!.success).toBe(false);
  });

  it('keeps the code valid, because a failed send can be a false negative', async () => {
    sms.reset();
    sms.mode = 'fail';
    await requestOtp({ phone: PHONE }).catch(() => {});

    // The invariant the old test protected. The challenge is not retired: if
    // the customer did receive this code despite the provider reporting
    // failure, it must still work.
    const code = sms.lastCode()!;
    expect(code).toBeTruthy();
    await expect(verifyOtp({ phone: PHONE, code })).resolves.toBeTruthy();
  });

  it('answers a failing send identically for every number', async () => {
    // The enumeration question, as an assertion. The refusal is a property of
    // the gateway, not of the number, so it cannot be used to tell one number
    // from another.
    sms.reset();
    sms.mode = 'fail';
    const first = await requestOtp({ phone: PHONE }).catch((e) => e);
    const second = await requestOtp({ phone: OTHER }).catch((e) => e);

    expect(first.code).toBe(second.code);
    expect(first.message).toBe(second.message);
  });

  /* ---------------- audit + lifecycle ---------------- */

  it('writes an audit trail without ever recording the code', async () => {
    const code = await issueCode();
    await verifyOtp({ phone: PHONE, code });

    const events = await db()
      .select()
      .from(authEvents)
      .orderBy(desc(authEvents.createdAt));

    const types = events.map((e) => e.eventType);
    expect(types).toContain('otp_requested');
    expect(types).toContain('otp_verified');
    expect(types).toContain('account_created');
    expect(types).toContain('session_created');

    expect(JSON.stringify(events)).not.toContain(code);
  });

  it('purges spent challenges past the retention window', async () => {
    await issueCode();
    await db()
      .update(otpChallenges)
      .set({ createdAt: new Date(Date.now() - 48 * 3_600_000) })
      .where(eq(otpChallenges.phoneE164, PHONE));

    const purged = await purgeExpiredOtpChallenges(24 * 3_600_000);
    expect(purged).toBe(1);
    expect(await db().select().from(otpChallenges)).toHaveLength(0);
    // The durable record survives.
    expect((await db().select().from(authEvents)).length).toBeGreaterThan(0);
  });
});
