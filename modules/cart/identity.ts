import { createHash, randomBytes } from 'node:crypto';
import type { NextRequest } from 'next/server';
import { env } from '@/core/config/env';
import type { SessionPrincipal } from '@/core/security/session';

/**
 * Who owns a cart or wishlist.
 *
 * Exactly two answers, and the server decides both:
 *
 *   - a signed-in customer, taken from the verified session; or
 *   - a guest, identified by an opaque cookie token.
 *
 * A client-supplied user id or cart id is never an owner. Every service in
 * this module takes an `Owner` produced here, so there is no code path where
 * a request body can nominate whose cart it is operating on.
 */

export const GUEST_CART_COOKIE = 'ao_guest_cart';

/** 32 bytes of CSPRNG output — the same strength as a session token. */
const TOKEN_BYTES = 32;

/**
 * Guest retention: 60 days from creation, matching the cookie exactly.
 *
 * Exported so the cart records the same figure server-side — a cart that
 * outlives its cookie is unreachable storage, and one that dies first strands
 * a cookie pointing at nothing.
 */
export const GUEST_CART_TTL_DAYS = 60;
const GUEST_TTL_DAYS = GUEST_CART_TTL_DAYS;

export type Owner =
  | { kind: 'user'; userId: string }
  | { kind: 'guest'; tokenHash: string };

export function generateGuestToken(): string {
  return randomBytes(TOKEN_BYTES).toString('base64url');
}

/**
 * Hash stored at rest.
 *
 * Unsalted SHA-256, deliberately: this is a lookup key for a high-entropy
 * random token, not a password. A salt would make it unlookupable and adds
 * nothing against an attacker who cannot brute-force 256 bits anyway.
 */
export function hashGuestToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function guestCookieOptions() {
  return {
    // Unreadable to JavaScript, so an XSS bug cannot exfiltrate the cart token.
    httpOnly: true,
    secure: env.APP_ENV !== 'local',
    sameSite: 'lax' as const,
    path: '/',
    expires: new Date(Date.now() + GUEST_TTL_DAYS * 86_400_000),
  };
}

/**
 * Serialises the guest cookie for a `Set-Cookie` header.
 *
 * Written as a header rather than through `cookies()` from `next/headers`:
 * that helper throws outside a request scope, which would make every write
 * endpoint impossible to call from a test. `Secure` is omitted locally
 * because a cookie marked Secure is dropped over plain http.
 */
export function serializeGuestCookie(token: string, maxAgeSeconds?: number): string {
  const options = guestCookieOptions();
  const parts = [
    `${GUEST_CART_COOKIE}=${token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSeconds ?? GUEST_TTL_DAYS * 86_400}`,
  ];
  if (options.secure) parts.push('Secure');
  return parts.join('; ');
}

/** Expires the guest cookie immediately. */
export function clearedGuestCookie(): string {
  return serializeGuestCookie('', 0);
}

/** Cookie value as sent by the browser, if any. Never logged. */
export function readGuestToken(req: NextRequest): string | undefined {
  const raw = req.cookies.get(GUEST_CART_COOKIE)?.value;
  if (!raw) return undefined;
  // A malformed cookie is treated as absent rather than as a lookup miss, so
  // a crafted value cannot probe for hash collisions.
  return /^[A-Za-z0-9_-]{32,128}$/.test(raw) ? raw : undefined;
}

/**
 * Resolves the owner for a request.
 *
 * A signed-in customer always wins: once authenticated, the account's cart is
 * the cart, and a stale guest cookie must not shadow it. The guest cookie is
 * still read on those requests so the merge path can find it.
 */
export function resolveOwner(
  principal: SessionPrincipal | null,
  guestToken: string | undefined
): Owner | null {
  if (principal) return { kind: 'user', userId: principal.userId };
  if (guestToken) return { kind: 'guest', tokenHash: hashGuestToken(guestToken) };
  return null;
}

/**
 * Describes an owner for logs.
 *
 * Returns a short prefix of the hash, never the token and never the full
 * hash: enough to correlate two log lines, not enough to look a cart up.
 */
export function describeOwner(owner: Owner): string {
  return owner.kind === 'user' ? `user:${owner.userId}` : `guest:${owner.tokenHash.slice(0, 8)}`;
}
