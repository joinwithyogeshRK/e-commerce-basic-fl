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
    expect(principal?.permissions.has('catalog:product.write_own')).toBe(false);
    expect(principal?.sellerIds).toEqual([]);
  });

  /* ---------------- delivery independence ---------------- */

  it('still verifies when SMS delivery failed, and records the failure', async () => {
    sms.reset();
    sms.mode = 'fail';
    const result = await requestOtp({ phone: PHONE });
    const code = result.devCode!;

    const [challenge] = await db().select().from(otpChallenges);
    expect(challenge.deliveryStatus).toBe('failed');

    // The code is valid regardless of carrier outcome — verification does not
    // depend on the delivery path.
    await expect(verifyOtp({ phone: PHONE, code })).resolves.toBeTruthy();
  });

  it('does not throw when the provider itself throws', async () => {
    sms.reset();
    sms.mode = 'throw';
    await expect(requestOtp({ phone: PHONE })).resolves.toBeTruthy();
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
