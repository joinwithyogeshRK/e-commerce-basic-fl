import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { env } from '../config/env';
import { resolveSession, SESSION_COOKIE, type SessionPrincipal } from './session';
import { getClerkPrincipal } from './clerk-session';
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

/**
 * Resolves the current principal, or null. Never throws on anonymous.
 *
 * ── Why both doors stay open ───────────────────────────────────────────────
 * Clerk is the way in for customers now. The cookie session is not removed,
 * because nine accounts predate Clerk and because the fixed-code admin
 * sign-in is what makes the admin testable without a third party being
 * reachable. Either produces the same `SessionPrincipal`, built from this
 * database, so nothing downstream can tell which door was used.
 *
 * Clerk is tried first: if someone holds both, the one they signed in with
 * most recently should win, and a Clerk session is the newer mechanism.
 */
export async function getPrincipal(): Promise<SessionPrincipal | null> {
  if (!env.DATABASE_URL) return null;

  const clerk = await getClerkPrincipal();
  if (clerk) return clerk;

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

/** True when the database is not configured — used to degrade honestly. */
export const isDatabaseConfigured = (): boolean => Boolean(env.DATABASE_URL);
