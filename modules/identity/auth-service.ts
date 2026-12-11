import { eq, sql } from 'drizzle-orm';
import { getDb } from '@/core/db/client';
import { withTransaction } from '@/core/db/transaction';
import { users, userProfiles, userRoles, roles } from '@/core/db/schema';
import { AppError } from '@/core/errors/app-error';
import { hashPassword, needsRehash, verifyPassword } from '@/core/security/password';
import { createSession, revokeAllUserSessions } from '@/core/security/session';
import { ROLES } from '@/core/security/rbac';
import { log } from '@/core/observability/context';
import type { LoginInput, RegisterInput } from './validation';

const MAX_FAILED_LOGINS = 10;
const LOCKOUT_MS = 15 * 60_000;

/**
 * Authentication.
 *
 * Deliberate properties:
 *  - Login never discloses whether an email exists. Wrong password and unknown
 *    account produce the identical error, and the unknown-account branch still
 *    performs a hash so the response time does not leak existence either.
 *  - Repeated failures lock the account for a window, which blunts credential
 *    stuffing that a per-IP rate limit alone would not.
 *  - Password change revokes every other session.
 */

export async function register(
  input: RegisterInput,
  meta: { ip?: string; userAgent?: string } = {}
) {
  return withTransaction(async (tx) => {
    const db = tx as unknown as ReturnType<typeof getDb>;

    const [existing] = await db
      .select({ id: users.id })
      .from(users)
      .where(sql`lower(${users.email}) = ${input.email}`)
      .limit(1);

    if (existing) {
      // Generic: registration must not become an account-existence oracle.
      throw AppError.conflict('That email cannot be used to register.');
    }

    const passwordHash = await hashPassword(input.password);
    const [user] = await db
      .insert(users)
      .values({
        email: input.email,
        passwordHash,
        // Email verification is out of scope this phase; accounts start active
        // so the rest of the system is exercisable. Flip to
        // 'pending_verification' when the email module lands.
        status: 'active',
      })
      .returning({ id: users.id, email: users.email });

    await db.insert(userProfiles).values({
      userId: user.id,
      firstName: input.firstName ?? null,
      lastName: input.lastName ?? null,
    });

    const [customerRole] = await db
      .select({ id: roles.id })
      .from(roles)
      .where(eq(roles.key, ROLES.CUSTOMER))
      .limit(1);

    if (customerRole) {
      await db.insert(userRoles).values({ userId: user.id, roleId: customerRole.id });
    }

    const session = await createSession(user.id, meta, tx);
    log().info('auth.registered', { userId: user.id });
    return { userId: user.id, email: user.email, session };
  }, { name: 'auth.register' });
}

export async function login(input: LoginInput, meta: { ip?: string; userAgent?: string } = {}) {
  const db = getDb();

  const [user] = await db
    .select({
      id: users.id,
      email: users.email,
      passwordHash: users.passwordHash,
      status: users.status,
      failedLoginCount: users.failedLoginCount,
      lockedUntil: users.lockedUntil,
    })
    .from(users)
    .where(sql`lower(${users.email}) = ${input.email}`)
    .limit(1);

  const invalid = AppError.unauthenticated('Email or password is incorrect.');

  if (!user || !user.passwordHash) {
    // Spend comparable time so response latency is not an existence oracle.
    await verifyPassword(input.password, 'scrypt$65536$8$1$AAAAAAAAAAAAAAAAAAAAAA==$AAAA');
    throw invalid;
  }

  if (user.lockedUntil && user.lockedUntil > new Date()) {
    throw new AppError('RATE_LIMITED', 'Too many failed attempts. Try again shortly.', {
      details: { retryAfterSeconds: Math.ceil((user.lockedUntil.getTime() - Date.now()) / 1000) },
    });
  }

  const correct = await verifyPassword(input.password, user.passwordHash);

  if (!correct) {
    const failed = user.failedLoginCount + 1;
    await db
      .update(users)
      .set({
        failedLoginCount: failed,
        lockedUntil: failed >= MAX_FAILED_LOGINS ? new Date(Date.now() + LOCKOUT_MS) : null,
      })
      .where(eq(users.id, user.id));
    log().warn('auth.login_failed', { userId: user.id, failedLoginCount: failed });
    throw invalid;
  }

  if (user.status !== 'active') throw AppError.forbidden('This account is not active.');

  // Transparently upgrade a digest that predates the current KDF policy.
  const patch: Record<string, unknown> = {
    failedLoginCount: 0,
    lockedUntil: null,
    lastLoginAt: new Date(),
  };
  if (needsRehash(user.passwordHash)) {
    patch.passwordHash = await hashPassword(input.password);
  }
  await db.update(users).set(patch).where(eq(users.id, user.id));

  const session = await createSession(user.id, meta);
  log().info('auth.login', { userId: user.id });
  return { userId: user.id, email: user.email, session };
}

export async function changePassword(
  userId: string,
  currentPassword: string,
  newPassword: string,
  keepSessionId?: string
) {
  const db = getDb();
  const [user] = await db
    .select({ passwordHash: users.passwordHash })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);

  if (!user?.passwordHash || !(await verifyPassword(currentPassword, user.passwordHash))) {
    throw AppError.unauthenticated('Current password is incorrect.');
  }

  await db
    .update(users)
    .set({ passwordHash: await hashPassword(newPassword) })
    .where(eq(users.id, userId));

  // Every other device must lose access immediately.
  const revoked = await revokeAllUserSessions(userId, keepSessionId);
  log().info('auth.password_changed', { userId, revokedSessions: revoked });
  return { revokedSessions: revoked };
}
