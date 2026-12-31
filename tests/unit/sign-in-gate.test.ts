import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * The client's idea of "signed in" must match the server's.
 *
 * ── The bug this exists to prevent ─────────────────────────────────────────
 * This shop has two front doors: Clerk, and the phone one-time code that
 * predates it. The server honours both — `core/http/handler.ts` tries Clerk
 * and falls back to the session cookie. The add-to-bag gate asked Clerk
 * alone, so a shopper holding a valid cookie session was reported signed
 * OUT: "Add to bag" refused and redirected them to a sign-in page they did
 * not need, while the API behind the button would have accepted the exact
 * same request. Proven by posting the cookie straight at
 * `/api/v1/cart/items`, which returned 200 and a cart.
 *
 * It is the same disagreement that once made a freshly placed order 404 —
 * two doors, one piece of code that knows about one — which is why
 * `auth-resolution-order.test.ts` exists for the two server paths. This is
 * the third path, on the client.
 *
 * ── Why this is asserted on the source text ────────────────────────────────
 * The gate is a React context provider whose answer depends on Clerk's hook
 * and a fetch. Rendering it would mean mocking both, at which point the
 * mocks encode the assumption under test. What has to stay true is simply
 * that this file consults the session endpoint when Clerk says no.
 */

const gate = readFileSync('components/auth/SignInGate.tsx', 'utf8');

describe('the add-to-bag gate', () => {
  it('asks Clerk', () => {
    expect(gate).toContain('useAuth');
  });

  it('also asks the application’s own session', () => {
    expect(gate).toContain('/api/v1/auth/session');
  });

  it('short-circuits when Clerk already says yes', () => {
    // A Clerk-signed shopper must not pay for a request they do not need.
    expect(gate).toMatch(/if \(isSignedIn\) return true;/);
  });

  it('asks at most once per visit', () => {
    // The answer cannot change without a navigation, and a shopper adding
    // five things should not be asked five times.
    expect(gate).toContain('cookieAnswer.current ??=');
  });

  it('does not ask on mount', () => {
    // It did, and a trace of the bag page showed the request queueing behind
    // Clerk's handshake and the cart read and slowing both. A visitor who
    // never adds anything should never trigger it.
    expect(gate).not.toContain('useEffect');
  });

  it('treats an unreachable check as signed out, not as signed in', () => {
    // Letting the click through would post a request the server rejects.
    const block = gate.slice(gate.indexOf('} catch {'), gate.indexOf('})();'));
    expect(block).toContain('return false');
  });
});

describe('the cart', () => {
  const cart = readFileSync('components/cart/CartProvider.tsx', 'utf8');

  it('consults both doors before turning a shopper away', () => {
    expect(cart).toContain('await gate.ensureSignedIn()');
    // The old check — Clerk's answer alone — must not be what decides.
    expect(cart).not.toMatch(/if \(!gate\.signedIn\)/);
  });
});
