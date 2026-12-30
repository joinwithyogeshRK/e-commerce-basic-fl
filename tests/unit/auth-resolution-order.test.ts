import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * The two authentication paths must try the same door first.
 *
 * ── The bug this exists to prevent ─────────────────────────────────────────
 * The API handler tried the cookie first and the page guard tried Clerk
 * first. One person holding both sessions therefore resolved as two
 * different users depending on which code ran: the checkout API placed an
 * order under their phone-OTP account, and the order page then looked for
 * it under their Clerk account and returned 404 — an order that existed and
 * was invisible to the person who placed it.
 *
 * ── Why this is asserted on the source text ────────────────────────────────
 * Because the thing being protected is an ordering between two calls in two
 * different files, and there is no runtime surface that exposes it. A
 * behavioural test would need both a live Clerk session and a cookie
 * session for the same person, which is precisely the state that is hard to
 * construct and was never constructed — which is why the bug shipped.
 */

const handler = readFileSync('core/http/handler.ts', 'utf8');
const guards = readFileSync('core/security/guards.ts', 'utf8');

/** Which of the two resolvers is called first in a file. */
function firstDoor(source: string): 'clerk' | 'cookie' | null {
  const clerk = source.indexOf('getClerkPrincipal(');
  // The call, not the import.
  const cookie = source.indexOf('resolveSession(');
  if (clerk === -1 || cookie === -1) return null;
  return clerk < cookie ? 'clerk' : 'cookie';
}

describe('both authentication paths resolve in the same order', () => {
  it('the API handler tries Clerk first', () => {
    expect(firstDoor(handler)).toBe('clerk');
  });

  it('the page guard tries Clerk first', () => {
    expect(firstDoor(guards)).toBe('clerk');
  });

  it('and they agree with each other', () => {
    expect(firstDoor(handler)).toBe(firstDoor(guards));
  });

  it('both still fall back to the cookie session', () => {
    // Nine accounts predate Clerk, and the fixed-code admin sign-in is what
    // makes the admin testable. Neither path may drop it.
    expect(handler).toMatch(/resolveSession\(/);
    expect(guards).toMatch(/resolveSession\(/);
  });
});
