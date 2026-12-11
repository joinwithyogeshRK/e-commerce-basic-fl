import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { env } from '../config/env';
import { resolveSession, SESSION_COOKIE, type SessionPrincipal } from './session';
import { requirePermission, type Permission } from './rbac';

/**
 * Server Component guards.
 *
 * Authorisation is evaluated on the server, before any markup is produced.
 * A client-side check is a UX affordance, never a security boundary — this is
 * the boundary. Every protected layout calls one of these.
 */

export type GuardResult =
  | { state: 'ok'; principal: SessionPrincipal }
  | { state: 'unconfigured' };

/** Resolves the current principal, or null. Never throws on anonymous. */
export async function getPrincipal(): Promise<SessionPrincipal | null> {
  if (!env.DATABASE_URL) return null;
  try {
    const jar = await cookies();
    return await resolveSession(jar.get(SESSION_COOKIE)?.value);
  } catch {
    return null;
  }
}

/** Requires a signed-in user; otherwise sends them to login with a return path. */
export async function requireUser(returnTo: string): Promise<SessionPrincipal> {
  const principal = await getPrincipal();
  if (!principal) redirect(`/login?next=${encodeURIComponent(returnTo)}`);
  return principal;
}

/** Requires a specific permission. Missing permission renders the 403 boundary. */
export async function requirePermissionPage(
  permission: Permission,
  returnTo: string
): Promise<SessionPrincipal> {
  const principal = await requireUser(returnTo);
  requirePermission(principal, permission);
  return principal;
}

/**
 * Seller area guard. Returns the seller accounts this principal may act on;
 * every query in the seller area must be filtered by one of them.
 */
export async function requireSellerContext(
  returnTo: string
): Promise<{ principal: SessionPrincipal; sellerIds: string[] }> {
  const principal = await requireUser(returnTo);
  if (principal.sellerIds.length === 0) redirect('/seller/onboarding');
  return { principal, sellerIds: principal.sellerIds };
}

/** True when the database is not configured — used to degrade honestly. */
export const isDatabaseConfigured = (): boolean => Boolean(env.DATABASE_URL);
