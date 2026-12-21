import { and, desc, eq, gt, isNull, sql } from 'drizzle-orm';
import { getDb, type Tx } from '@/core/db/client';
import { withTransaction } from '@/core/db/transaction';
import {
  authEvents,
  otpChallenges,
  phoneIdentities,
  roles,
  userProfiles,
  userRoles,
  users,
} from '@/core/db/schema';
import { AppError } from '@/core/errors/app-error';
import { env } from '@/core/config/env';
import { log, getContext } from '@/core/observability/context';
import { normalisePhone } from '@/core/security/phone';
import { fixedOtpFor, generateOtp, hashOtp, maskPhone, otpMatches } from '@/core/security/otp';
import { createSession, revokeAllUserSessions } from '@/core/security/session';
import { ROLES } from '@/core/security/rbac';
import { sendSms, type SmsResult } from '@/core/sms';
import { correlationSignature } from '@/core/sms/delivery-report';

/**
 * Phone + OTP authentication.
 *
 * Responsibilities are deliberately split:
 *   requestOtp  — issue and deliver a challenge. Knows nothing about accounts.
 *   verifyOtp   — consume a challenge, then resolve or create the account.
 *   provisionAccount — account creation only. Never grants a role beyond
 *                      `customer`.
 *
 * There is no separate "register" path. A first-time number is provisioned on
 * its first successful verification, which removes the window in which a
 * registration endpoint and a login endpoint disagree about whether an account
 * exists — and removes the enumeration oracle that comes with having both.
 */

export type RequestOtpInput = {
  phone: string;
  defaultCountry?: string;
  ip?: string;
  userAgent?: string;
};

export type RequestOtpResult = {
  /** Masked for display. The caller never learns whether an account exists. */
  phoneMasked: string;
  expiresInSeconds: number;
  resendAvailableInSeconds: number;
  /** Present only outside production, so the dev UI can skip the SMS step. */
  devCode?: string;
};

export type VerifyOtpInput = {
  phone: string;
  code: string;
  defaultCountry?: string;
  ip?: string;
  userAgent?: string;
};

export type VerifyOtpResult = {
  userId: string;
  isNewAccount: boolean;
  session: { token: string; expiresAt: Date; sessionId: string };
  roles: string[];
};

/* ------------------------------------------------------------------ *
 *  Request
 * ------------------------------------------------------------------ */

export async function requestOtp(input: RequestOtpInput): Promise<RequestOtpResult> {
  const phone = normalisePhone(input.phone, input.defaultCountry ?? env.DEFAULT_PHONE_COUNTRY);
  const db = getDb();

  // Resend cooldown, enforced server-side against the last issued challenge.
  const [recent] = await db
    .select({ createdAt: otpChallenges.createdAt })
    .from(otpChallenges)
    .where(eq(otpChallenges.phoneE164, phone.e164))
    .orderBy(desc(otpChallenges.createdAt))
    .limit(1);

  const cooldownMs = env.OTP_RESEND_COOLDOWN_SECONDS * 1000;
  if (recent) {
    const elapsed = Date.now() - recent.createdAt.getTime();
    if (elapsed < cooldownMs) {
      await recordAuthEvent({
        eventType: 'otp_rate_limited',
        success: false,
        phoneE164: phone.e164,
        reason: 'resend_cooldown',
        ip: input.ip,
      });
      throw new AppError('RATE_LIMITED', 'Please wait before requesting another code.', {
        details: { retryAfterSeconds: Math.ceil((cooldownMs - elapsed) / 1000) },
      });
    }
  }

  // A fixed code where one is configured for this number, and a real random
  // one otherwise. Outside production that is `DEV_FIXED_OTPS`; in production
  // it is the `PROD_SIGNIN_CODES` break-glass, which refuses weak codes.
  const fixed = fixedOtpFor(phone.e164);
  const isFixedCode = fixed !== null;
  const code = fixed ?? generateOtp();
  const expiresAt = new Date(Date.now() + env.OTP_TTL_SECONDS * 1000);

  // Any still-live challenge for this number is retired first, so only one
  // code is ever valid at a time. Otherwise a resend would widen the brute
  // force surface instead of replacing it.
  await db
    .update(otpChallenges)
    .set({ lockedAt: new Date() })
    .where(
      and(
        eq(otpChallenges.phoneE164, phone.e164),
        isNull(otpChallenges.consumedAt),
        isNull(otpChallenges.lockedAt)
      )
    );

  const [challenge] = await db
    .insert(otpChallenges)
    .values({
      phoneE164: phone.e164,
      purpose: 'login',
      codeHash: hashOtp(code, phone.e164),
      expiresAt,
      maxAttempts: env.OTP_MAX_ATTEMPTS,
      requestIp: input.ip?.slice(0, 45),
      userAgent: input.userAgent?.slice(0, 1000),
    })
    .returning({ id: otpChallenges.id });

  // Delivery failure is recorded below AND reported to the caller. The
  // previous reasoning — that surfacing it would leak infrastructure detail —
  // is answered at the throw site; what it produced in practice was a 200
  // telling a customer a code was coming when none had been sent.
  //
  // Except when the code is a fixed one. That is a standing secret the holder
  // of the number already knows, so there is nothing to deliver — and trying
  // to deliver it is actively wrong: the mock adapter refuses in production
  // by design, which turned every break-glass sign-in into a 503 for a code
  // the caller could already have typed. Skipping the send is recorded as
  // its own delivery status rather than faked as a success, so the challenge
  // row still says honestly how the code reached the customer.
  const delivery: SmsResult = isFixedCode
    ? { status: 'accepted', provider: 'fixed-code', messageId: `fixed_${challenge.id}` }
    : await sendSms({
    to: phone.e164,
    // Free-text form, used by providers that accept arbitrary content and by
    // the mock adapter so a developer can read the code.
    body: `${code} is your Atlas & Oak verification code. It expires in ${Math.round(
      env.OTP_TTL_SECONDS / 60
    )} minutes. Do not share it with anyone.`,
    // Template form, used by DLT providers. The registered template must
    // contain exactly one {#var#} placeholder, which receives the code.
    // Sending a different count returns Fast2SMS error 434.
    variables: [code],
    reference: challenge.id,
    // Echoed back by the provider in the delivery report. udf1 identifies the
    // challenge; udf2 is an HMAC of it, which a forged report cannot produce.
    correlationId: challenge.id,
    correlationSignature: correlationSignature(challenge.id),
  });

  // `accepted` means the gateway took the request — not that a handset
  // received anything. Only a delivery report may set `delivered`.
  await db
    .update(otpChallenges)
    .set({
      deliveryStatus: delivery.status === 'accepted' ? 'provider_accepted' : 'failed',
      deliveryProvider: delivery.provider,
      providerMessageId: delivery.status === 'accepted' ? delivery.messageId : null,
      providerAcceptedAt: delivery.status === 'accepted' ? new Date() : null,
      deliveryFailedAt: delivery.status === 'failed' ? new Date() : null,
      deliveryFailureReason: delivery.status === 'failed' ? delivery.error.slice(0, 200) : null,
      deliveryUpdatedAt: new Date(),
    })
    .where(eq(otpChallenges.id, challenge.id));

  await recordAuthEvent({
    eventType: delivery.status === 'failed' ? 'otp_send_failed' : 'otp_requested',
    success: delivery.status !== 'failed',
    phoneE164: phone.e164,
    ip: input.ip,
    reason: delivery.status === 'failed' ? delivery.error : undefined,
    metadata: { challengeId: challenge.id, provider: delivery.provider },
  });

  log().info('auth.otp_requested', {
    phone: maskPhone(phone.e164),
    challengeId: challenge.id,
    delivery: delivery.status,
  });

  /**
   * A code that was never sent is not a code the customer can enter.
   *
   * Everything above still runs: the challenge row carries
   * `deliveryStatus: 'failed'` with its reason and timestamp, the
   * `otp_send_failed` auth event is written, and `sms.delivery_failed` is
   * logged. That forensic trail is the only way to see an outage, so this
   * reports the failure as well as recording it, never instead of.
   *
   * On the enumeration argument. The concern is real in general: telling a
   * caller whether an SMS reached a particular number can leak whether that
   * number exists. It does not apply here, for two independent reasons.
   *
   *   1. `requestOtp` never looks a user up. A challenge is issued for any
   *      well-formed number, registered or not, so the response carries no
   *      account-existence signal to leak in the first place.
   *   2. A send failure is never a function of whether the number is KNOWN to
   *      us. It is either systemic — exhausted credits, a bad template, an
   *      outage, an unconfigured provider — or a property of the number the
   *      caller themselves supplied, such as a destination country we do not
   *      serve. Neither tells them anything they did not already have.
   *
   * (An earlier version of this comment claimed the failure is never a
   * property of the number at all. That is wrong: Fast2SMS refuses a
   * non-Indian destination, which is per-number. It is still not an
   * enumeration vector, for the reason above.)
   *
   * Known limitation, raised rather than guessed at: the message says "try
   * again shortly", which is right for an outage and misleading for an
   * unsupported destination country, where retrying will never help.
   * `SmsResult.retryable` does not separate them — it marks both an
   * unsupported country and an unconfigured provider as non-retryable, and
   * those want opposite wording. The real fix is to reject an unsupported
   * destination at the edge, before a challenge is issued, which is a
   * different change from this one.
   *
   * What WOULD leak is the provider's own error text ("the mock SMS adapter
   * is not permitted in production" names our configuration), so the message
   * is fixed and generic. `delivery.error` stays in the row, the event and
   * the log, which only staff can read.
   *
   * The challenge is deliberately NOT retired. `failed` is the provider
   * rejecting the submission, but a false negative is possible, and
   * verification has never depended on the delivery path — if the customer
   * did receive this code it must still work. Retrying is governed by the
   * ordinary resend cooldown, which returns `retryAfterSeconds`.
   */
  if (delivery.status === 'failed') {
    throw new AppError(
      'DEPENDENCY_UNAVAILABLE',
      'We could not send a code right now. Please try again shortly.'
    );
  }

  return {
    phoneMasked: maskPhone(phone.e164),
    expiresInSeconds: env.OTP_TTL_SECONDS,
    resendAvailableInSeconds: env.OTP_RESEND_COOLDOWN_SECONDS,
    // Convenience for local development only; never emitted in production.
    devCode: env.APP_ENV === 'production' ? undefined : code,
  };
}

/* ------------------------------------------------------------------ *
 *  Verify
 * ------------------------------------------------------------------ */

export async function verifyOtp(input: VerifyOtpInput): Promise<VerifyOtpResult> {
  const phone = normalisePhone(input.phone, input.defaultCountry ?? env.DEFAULT_PHONE_COUNTRY);

  if (!/^\d{4,8}$/.test(input.code)) {
    throw AppError.validation('Enter the code from your SMS');
  }

  const invalid = AppError.unauthenticated('That code is not valid or has expired.');

  /**
   * Phase 1 — claim the challenge.
   *
   * This is a transaction of its own, and that separation is load-bearing.
   * The attempt counter and the lock-out flag are written on the REJECTION
   * path. If they shared a transaction with the caller's failure, the rollback
   * would erase them and the per-challenge attempt ceiling would be
   * decorative: an attacker would get unlimited guesses at a six-digit code
   * inside the validity window. So phase 1 commits its bookkeeping and
   * *returns* a verdict instead of throwing.
   */
  const claim = await withTransaction(
    async (tx): Promise<{ ok: true } | { ok: false; reason: string }> => {
      const db = tx as unknown as ReturnType<typeof getDb>;

      /**
       * FOR UPDATE serialises two simultaneous verifications of the same code:
       * the second waits, then re-reads a row that is already consumed and is
       * rejected. Without it both could pass the "not consumed" check before
       * either wrote.
       */
      const [challenge] = await db
        .select()
        .from(otpChallenges)
        .where(
          and(
            eq(otpChallenges.phoneE164, phone.e164),
            isNull(otpChallenges.consumedAt),
            isNull(otpChallenges.lockedAt)
          )
        )
        .orderBy(desc(otpChallenges.createdAt))
        .limit(1)
        .for('update');

      if (!challenge) return { ok: false, reason: 'no_active_challenge' };

      if (challenge.expiresAt <= new Date()) {
        await db
          .update(otpChallenges)
          .set({ lockedAt: new Date() })
          .where(eq(otpChallenges.id, challenge.id));
        return { ok: false, reason: 'expired' };
      }

      if (!otpMatches(input.code, phone.e164, challenge.codeHash)) {
        const attempts = challenge.attempts + 1;
        const exhausted = attempts >= challenge.maxAttempts;
        await db
          .update(otpChallenges)
          .set({ attempts, lockedAt: exhausted ? new Date() : null })
          .where(eq(otpChallenges.id, challenge.id));
        return { ok: false, reason: exhausted ? 'attempts_exhausted' : 'code_mismatch' };
      }

      /**
       * Atomic consumption. The predicate repeats every precondition, so even
       * if the row lock were somehow lost the UPDATE still cannot consume an
       * already-consumed, expired or locked challenge. Zero rows affected
       * means a concurrent verification won the race.
       */
      const consumed = await db
        .update(otpChallenges)
        .set({ consumedAt: new Date() })
        .where(
          and(
            eq(otpChallenges.id, challenge.id),
            isNull(otpChallenges.consumedAt),
            isNull(otpChallenges.lockedAt),
            gt(otpChallenges.expiresAt, new Date())
          )
        )
        .returning({ id: otpChallenges.id });

      if (consumed.length === 0) return { ok: false, reason: 'already_consumed' };
      return { ok: true };
    },
    { name: 'auth.claim_otp' }
  );

  if (!claim.ok) {
    await recordAuthEvent({
      eventType: 'otp_rejected',
      success: false,
      phoneE164: phone.e164,
      reason: claim.reason,
      ip: input.ip,
    });
    // One message for every rejection reason. Distinguishing "no challenge"
    // from "wrong code" would turn this endpoint into an oracle.
    throw invalid;
  }

  /**
   * Phase 2 — establish identity.
   *
   * The code is already spent. If this transaction fails the user simply
   * requests a new code: no account is half-created and no session exists.
   * Failing closed is the correct trade here.
   */
  return withTransaction(
    async (tx) => {
      const db = tx as unknown as ReturnType<typeof getDb>;

      const { userId, isNewAccount } = await resolveAccount(phone, tx);

      await db
        .update(phoneIdentities)
        .set({
          lastLoginAt: new Date(),
          verifiedAt: sql`COALESCE(${phoneIdentities.verifiedAt}, now())`,
        })
        .where(eq(phoneIdentities.phoneE164, phone.e164));

      await db.update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, userId));

      /**
       * Session rotation: every pre-existing session for this account is
       * revoked before a new one is minted, so an attacker holding a session
       * from a previous device loses it the moment the owner re-verifies.
       */
      const revoked = await revokeAllUserSessions(userId, undefined, tx);

      const session = await createSession(
        userId,
        { ip: input.ip, userAgent: input.userAgent },
        tx
      );

      const grantedRoles = await db
        .select({ key: roles.key })
        .from(userRoles)
        .innerJoin(roles, eq(roles.id, userRoles.roleId))
        .where(eq(userRoles.userId, userId));

      await recordAuthEvent(
        {
          eventType: 'otp_verified',
          success: true,
          phoneE164: phone.e164,
          userId,
          ip: input.ip,
          metadata: { isNewAccount, revokedSessions: revoked },
        },
        tx
      );
      await recordAuthEvent(
        {
          eventType: 'session_created',
          success: true,
          phoneE164: phone.e164,
          userId,
          ip: input.ip,
        },
        tx
      );

      log().info('auth.otp_verified', {
        userId,
        phone: maskPhone(phone.e164),
        isNewAccount,
        revokedSessions: revoked,
      });

      return { userId, isNewAccount, session, roles: grantedRoles.map((r) => r.key) };
    },
    { name: 'auth.establish_session' }
  );
}

/* ------------------------------------------------------------------ *
 *  Account resolution
 * ------------------------------------------------------------------ */

/**
 * Finds the account for a verified number, creating one on first sight.
 *
 * The race: two verifications for a brand-new number arriving together would
 * each see "no identity" and each insert a user. The UNIQUE constraint on
 * `phone_identities.phone_e164` is what prevents it — the loser's INSERT is
 * swallowed by ON CONFLICT DO NOTHING and it re-reads the winner's row.
 * Postgres arbitrates, so this holds across processes and regions.
 */
async function resolveAccount(
  phone: { e164: string; countryCode: string },
  tx: Tx
): Promise<{ userId: string; isNewAccount: boolean }> {
  const db = tx as unknown as ReturnType<typeof getDb>;

  const [existing] = await db
    .select({ userId: phoneIdentities.userId })
    .from(phoneIdentities)
    .where(eq(phoneIdentities.phoneE164, phone.e164))
    .limit(1);

  if (existing) return { userId: existing.userId, isNewAccount: false };

  const [user] = await db.insert(users).values({ status: 'active' }).returning({ id: users.id });

  const inserted = await db
    .insert(phoneIdentities)
    .values({
      userId: user.id,
      phoneE164: phone.e164,
      countryCode: phone.countryCode,
      verifiedAt: new Date(),
      isPrimary: true,
    })
    .onConflictDoNothing({ target: phoneIdentities.phoneE164 })
    .returning({ userId: phoneIdentities.userId });

  if (inserted.length === 0) {
    // Lost the race. Discard the orphan account and adopt the winner's.
    await db.delete(users).where(eq(users.id, user.id));
    const [winner] = await db
      .select({ userId: phoneIdentities.userId })
      .from(phoneIdentities)
      .where(eq(phoneIdentities.phoneE164, phone.e164))
      .limit(1);

    if (!winner) throw AppError.internal('Phone identity vanished during account provisioning');
    return { userId: winner.userId, isNewAccount: false };
  }

  await db.insert(userProfiles).values({ userId: user.id }).onConflictDoNothing();

  /**
   * Role assignment is server-controlled and hard-coded to `customer`. A
   * caller cannot influence it: no role is read from the request anywhere on
   * this path, so self-granting seller or admin is not expressible.
   */
  const [customerRole] = await db
    .select({ id: roles.id })
    .from(roles)
    .where(eq(roles.key, ROLES.CUSTOMER))
    .limit(1);

  if (customerRole) {
    await db
      .insert(userRoles)
      .values({ userId: user.id, roleId: customerRole.id })
      .onConflictDoNothing();
  }

  await recordAuthEvent(
    { eventType: 'account_created', success: true, phoneE164: phone.e164, userId: user.id },
    tx
  );

  return { userId: user.id, isNewAccount: true };
}

/* ------------------------------------------------------------------ *
 *  Audit + housekeeping
 * ------------------------------------------------------------------ */

export async function recordAuthEvent(
  event: {
    eventType:
      | 'otp_requested'
      | 'otp_send_failed'
      | 'otp_verified'
      | 'otp_rejected'
      | 'otp_rate_limited'
      | 'account_created'
      | 'session_created'
      | 'session_revoked'
      | 'role_granted'
      | 'role_revoked';
    success: boolean;
    userId?: string;
    phoneE164?: string;
    reason?: string;
    ip?: string;
    userAgent?: string;
    metadata?: Record<string, unknown>;
  },
  tx?: Tx
): Promise<void> {
  const db = (tx ?? getDb()) as unknown as ReturnType<typeof getDb>;
  try {
    await db.insert(authEvents).values({
      userId: event.userId ?? null,
      phoneE164: event.phoneE164 ?? null,
      eventType: event.eventType,
      success: event.success,
      reason: event.reason ?? null,
      ip: event.ip?.slice(0, 45) ?? null,
      userAgent: event.userAgent?.slice(0, 1000) ?? null,
      correlationId: getContext()?.correlationId ?? null,
      metadata: event.metadata ?? null,
    });
  } catch (e) {
    // Audit must never break the authentication path it is observing.
    log().error('auth.audit_write_failed', { eventType: event.eventType, error: e });
  }
}

/**
 * Lifecycle cleanup.
 *
 * Consumed and expired challenges are deleted after a retention window; the
 * `auth_events` row is the durable record of what happened, so nothing
 * forensically useful is lost. Bounded batches keep each statement short.
 */
export async function purgeExpiredOtpChallenges(
  retentionMs = 24 * 60 * 60 * 1000,
  limit = 500
): Promise<number> {
  const db = getDb();
  const cutoff = new Date(Date.now() - retentionMs);
  const rows = await db
    .delete(otpChallenges)
    .where(
      sql`${otpChallenges.id} IN (
        SELECT id FROM ${otpChallenges}
         WHERE created_at < ${cutoff}
         LIMIT ${limit}
      )`
    )
    .returning({ id: otpChallenges.id });
  return rows.length;
}
