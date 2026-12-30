import { auth, currentUser } from '@clerk/nextjs/server';
import { env } from '../config/env';
import { log } from '@/core/observability/context';
import { principalForClerkUser, type ClerkIdentity } from './clerk-identity';
import type { SessionPrincipal } from './session';

/**
 * Reading the Clerk session, server-side.
 *
 * ── Why this is wrapped rather than called directly ────────────────────────
 * Three reasons, all of which bit something here already:
 *
 * 1. Clerk is optional. The keys may not be set — in a test run, in a
 *    deployment that has not been configured yet — and `auth()` throws when
 *    they are missing. A missing provider must mean "nobody is signed in",
 *    not a 500 on every page.
 *
 * 2. The principal every guard expects comes from this database, not from
 *    Clerk. This is the one place that conversion happens.
 *
 * 3. `currentUser()` is a network call to Clerk and `auth()` is not. The
 *    cheap one establishes whether anybody is signed in at all; the
 *    expensive one only runs when there is an identity to fetch.
 */

export function isClerkConfigured(): boolean {
  return Boolean(
    process.env.CLERK_SECRET_KEY && process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY
  );
}

/**
 * The signed-in Clerk user as a local principal, or null.
 *
 * Never throws. An unconfigured Clerk, an expired session and an anonymous
 * visitor are all the same answer to a caller: nobody is signed in.
 */
export async function getClerkPrincipal(): Promise<SessionPrincipal | null> {
  if (!isClerkConfigured() || !env.DATABASE_URL) return null;

  try {
    const { userId } = await auth();
    if (!userId) return null;

    const user = await currentUser();
    if (!user) return null;

    const identity: ClerkIdentity = {
      clerkUserId: user.id,
      email:
        user.primaryEmailAddress?.emailAddress ??
        user.emailAddresses[0]?.emailAddress ??
        null,
      // Clerk may carry a phone if the person added one. It is a contact
      // detail here, not an authentication factor — checkout asks for the
      // number the courier should ring, which may be a different one.
      phoneE164: user.primaryPhoneNumber?.phoneNumber ?? null,
    };

    return await principalForClerkUser(identity);
  } catch (error) {
    // A broken Clerk must not take the shop down. Anonymous is the safe
    // reading, and the log says why the page looked signed-out.
    log().warn('auth.clerk_resolve_failed', {
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}
