import type { NextRequest } from 'next/server';
import type { SessionPrincipal } from '@/core/security/session';
import {
  generateGuestToken,
  hashGuestToken,
  readGuestToken,
  resolveOwner,
  serializeGuestCookie,
  type Owner,
} from './identity';

/**
 * Turns a request into an owner, minting a guest identity when needed.
 *
 * Read paths call `ownerForRead`, which never sets a cookie: a crawler or a
 * health check should not acquire a cart token. Write paths call
 * `ownerForWrite`, which mints one on first use — the moment a guest
 * genuinely acquires a cart — and hands the `Set-Cookie` header back through
 * the route wrapper's `setHeader`.
 */

export function ownerForRead(
  req: NextRequest,
  principal: SessionPrincipal | null
): Owner | null {
  return resolveOwner(principal, readGuestToken(req));
}

export function ownerForWrite(
  req: NextRequest,
  principal: SessionPrincipal | null,
  setHeader: (name: string, value: string) => void
): Owner {
  if (principal) return { kind: 'user', userId: principal.userId };

  const existing = readGuestToken(req);
  if (existing) return { kind: 'guest', tokenHash: hashGuestToken(existing) };

  const token = generateGuestToken();
  setHeader('set-cookie', serializeGuestCookie(token));

  return { kind: 'guest', tokenHash: hashGuestToken(token) };
}
