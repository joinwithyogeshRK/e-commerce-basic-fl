import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { and, eq, gt, isNull, lt, sql } from 'drizzle-orm';
import { getDb, type Executor } from '../db/client';
import {
  permissions,
  phoneIdentities,
  rolePermissions,
  roles,
  sessions,
  userRoles,
  users,
} from '../db/schema';
import { env } from '../config/env';
import { AppError } from '../errors/app-error';

/**
 * Opaque server-side sessions.
 *
 * The browser receives a 256-bit random token. The database stores only its
 * SHA-256 digest, so a database compromise does not yield usable sessions —
 * the same reasoning as storing password hashes.
 *
 * Stateful sessions are chosen over JWTs on purpose. A marketplace must be
 * able to revoke access instantly: suspending a seller, closing an account, or
 * invalidating every device after a password change. A self-contained token
 * stays valid until it expires, which is the wrong failure mode here. The cost
 * is one indexed lookup per request, which is cheap next to the queries a page
 * already performs.
 */

export const SESSION_COOKIE = 'ao_session';
const TOKEN_BYTES = 32;

export type SessionPrincipal = {
  sessionId: string;
  userId: string;
  /** Primary phone in E.164 — the authentication identity. */
  phoneE164: string | null;
  /** Optional contact address. Never an authentication factor. */
  email: string | null;
  status: string;
  roles: string[];
  permissions: Set<string>;
  /** Seller accounts this user may act on, derived from scoped role grants. */
  sellerIds: string[];
};

export function generateSessionToken(): string {
  return randomBytes(TOKEN_BYTES).toString('base64url');
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** Constant-time comparison for any token echoed back to us. */
export function safeTokenEquals(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

export function sessionExpiry(from = new Date()): Date {
  return new Date(from.getTime() + env.SESSION_TTL_DAYS * 86_400_000);
}

export async function createSession(
  userId: string,
  meta: { ip?: string; userAgent?: string } = {},
  exec: Executor = getDb()
): Promise<{ token: string; expiresAt: Date; sessionId: string }> {
  const token = generateSessionToken();
  const expiresAt = sessionExpiry();

  const [row] = await (exec as ReturnType<typeof getDb>)
    .insert(sessions)
    .values({
      userId,
      tokenHash: hashToken(token),
      expiresAt,
      ip: meta.ip?.slice(0, 45),
      userAgent: meta.userAgent?.slice(0, 1000),
    })
    .returning({ id: sessions.id });

  return { token, expiresAt, sessionId: row.id };
}

/**
 * Resolves a raw cookie token into a principal with its permission set.
 *
 * One query joins session -> user -> roles -> permissions. Authorisation is
 * always evaluated from this server-side result; a role or permission sent by
 * the client is never trusted.
 */
export async function resolveSession(
  token: string | undefined,
  exec: Executor = getDb()
): Promise<SessionPrincipal | null> {
  if (!token) return null;

  const db = exec as ReturnType<typeof getDb>;
  const tokenHash = hashToken(token);

  const rows = await db
    .select({
      sessionId: sessions.id,
      userId: users.id,
      email: users.email,
      phoneE164: phoneIdentities.phoneE164,
      status: users.status,
      roleKey: roles.key,
      sellerId: userRoles.sellerId,
      permissionKey: permissions.key,
    })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .leftJoin(
      phoneIdentities,
      and(eq(phoneIdentities.userId, users.id), eq(phoneIdentities.isPrimary, true))
    )
    .leftJoin(userRoles, eq(userRoles.userId, users.id))
    .leftJoin(roles, eq(roles.id, userRoles.roleId))
    .leftJoin(rolePermissions, eq(rolePermissions.roleId, roles.id))
    .leftJoin(permissions, eq(permissions.id, rolePermissions.permissionId))
    .where(
      and(
        eq(sessions.tokenHash, tokenHash),
        isNull(sessions.revokedAt),
        gt(sessions.expiresAt, new Date()),
        isNull(users.deletedAt)
      )
    );

  if (rows.length === 0) return null;

  const head = rows[0];

  // A suspended or closed account keeps its session row but loses access.
  if (head.status !== 'active') {
    throw AppError.forbidden('This account is not active.');
  }

  const principal: SessionPrincipal = {
    sessionId: head.sessionId,
    userId: head.userId,
    email: head.email,
    phoneE164: head.phoneE164,
    status: head.status,
    roles: [...new Set(rows.map((r) => r.roleKey).filter((v): v is string => !!v))],
    permissions: new Set(rows.map((r) => r.permissionKey).filter((v): v is string => !!v)),
    sellerIds: [...new Set(rows.map((r) => r.sellerId).filter((v): v is string => !!v))],
  };

  return principal;
}

/** Sliding expiry: touch at most once an hour to avoid a write per request. */
export async function touchSession(sessionId: string, exec: Executor = getDb()): Promise<void> {
  const db = exec as ReturnType<typeof getDb>;
  await db
    .update(sessions)
    .set({ lastSeenAt: new Date(), expiresAt: sessionExpiry() })
    .where(
      and(
        eq(sessions.id, sessionId),
        lt(sessions.lastSeenAt, new Date(Date.now() - 3_600_000))
      )
    );
}

export async function revokeSession(sessionId: string, exec: Executor = getDb()): Promise<void> {
  const db = exec as ReturnType<typeof getDb>;
  await db.update(sessions).set({ revokedAt: new Date() }).where(eq(sessions.id, sessionId));
}

/** Used after a password change — every other device must be logged out. */
export async function revokeAllUserSessions(
  userId: string,
  except?: string,
  exec: Executor = getDb()
): Promise<number> {
  const db = exec as ReturnType<typeof getDb>;
  const result = await db
    .update(sessions)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(sessions.userId, userId),
        isNull(sessions.revokedAt),
        except ? sql`${sessions.id} <> ${except}` : undefined
      )
    )
    .returning({ id: sessions.id });
  return result.length;
}

/** Cookie attributes. `sameSite: lax` keeps top-level GET navigations working
 *  while blocking cross-site POSTs, which is the CSRF-relevant case. */
export function sessionCookieOptions(expiresAt: Date) {
  return {
    httpOnly: true,
    secure: env.APP_ENV !== 'local',
    sameSite: 'lax' as const,
    path: '/',
    expires: expiresAt,
  };
}
