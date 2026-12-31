'use client';

import { createContext, useCallback, useContext, useRef } from 'react';
import { useRouter, usePathname } from 'next/navigation';
import { useAuth } from '@clerk/nextjs';

/**
 * Whether the visitor is signed in, and how to send them to sign in.
 *
 * ── Why there are two providers instead of one conditional hook ────────────
 * `useAuth()` throws when `ClerkProvider` is not mounted, and Clerk is
 * optional here — a deployment without keys must still sell things. Calling
 * the hook conditionally is not allowed in React, so the condition is moved
 * up a level: one component calls the hook, the other never does, and the
 * caller picks between them. Each one's hook usage is unconditional.
 *
 * ── Why "signed in" defaults to true when Clerk is off ─────────────────────
 * Because the gate is Clerk's. With no Clerk there is nowhere to send
 * anyone, and refusing to add to a bag would simply break the shop. The
 * cart already works for anonymous visitors, which is the behaviour that
 * remains.
 *
 * ── Why Clerk is not the only answer ───────────────────────────────────────
 * This shop has two front doors. Clerk is one; the phone one-time code that
 * predates it is the other, and it is still how staff and every pre-Clerk
 * customer signs in. The server honours both — `core/http/handler.ts` tries
 * Clerk and falls back to the session cookie — but this gate asked Clerk
 * alone, so a shopper holding a perfectly good cookie session was reported
 * signed OUT. "Add to bag" then refused and bounced them to a sign-in page
 * they did not need, while the API behind it would have accepted the very
 * same request.
 *
 * That is the same disagreement that once made a placed order 404: two
 * doors, and one piece of code that knows about one of them. So when Clerk
 * says no, `ensureSignedIn()` asks the application's own session endpoint
 * before anything concludes the visitor is a stranger.
 *
 * ── Why that check waits for a click ───────────────────────────────────────
 * It ran on mount first, and a trace of the bag page showed why that was
 * wrong: the request joined a queue behind Clerk's handshake and the cart
 * read, on connections to a database in another region, and every one of
 * them got slower. A visitor who never adds anything to a bag should not
 * pay for an answer nobody asked for. It is asked at the moment it decides
 * something — the click — and the answer is kept for the rest of the visit.
 */

type Gate = {
  /** Clerk's answer. False does NOT mean "signed out" — see `ensureSignedIn`. */
  signedIn: boolean;
  /** True once Clerk has answered; until then `signedIn` is not meaningful. */
  ready: boolean;
  /**
   * The real answer, across both doors, asked at the point of use.
   *
   * Returns immediately when Clerk already says yes. Otherwise asks the
   * application's own session endpoint once and remembers the result.
   */
  ensureSignedIn: () => Promise<boolean>;
  /** Sends the visitor to sign in and back to where they were. */
  goToSignIn: () => void;
};

const SignInGateContext = createContext<Gate>({
  signedIn: true,
  ready: true,
  ensureSignedIn: async () => true,
  goToSignIn: () => {},
});

export function useSignInGate(): Gate {
  return useContext(SignInGateContext);
}

export default function SignInGate({
  enabled,
  children,
}: {
  enabled: boolean;
  children: React.ReactNode;
}) {
  return enabled ? (
    <ClerkGate>{children}</ClerkGate>
  ) : (
    <OpenGate>{children}</OpenGate>
  );
}

function ClerkGate({ children }: { children: React.ReactNode }) {
  const { isSignedIn, isLoaded } = useAuth();
  const router = useRouter();
  const pathname = usePathname();

  /** The cookie door's answer, asked at most once per visit. */
  const cookieAnswer = useRef<Promise<boolean> | null>(null);

  const ensureSignedIn = useCallback(async () => {
    if (isSignedIn) return true;

    cookieAnswer.current ??= (async () => {
      try {
        const res = await fetch('/api/v1/auth/session', { credentials: 'same-origin' });
        const payload = await res.json();
        return Boolean(payload?.data?.authenticated);
      } catch {
        // Unreachable. Treat as signed out rather than letting through a
        // request the server would reject anyway.
        return false;
      }
    })();

    return cookieAnswer.current;
  }, [isSignedIn]);

  const goToSignIn = useCallback(() => {
    // Carry where they were, so a shopper who was told to sign in lands back
    // on the product they were adding rather than the home page.
    router.push(`/sign-in?redirect_url=${encodeURIComponent(pathname || '/')}`);
  }, [router, pathname]);

  return (
    <SignInGateContext.Provider
      value={{ signedIn: Boolean(isSignedIn), ready: isLoaded, ensureSignedIn, goToSignIn }}
    >
      {children}
    </SignInGateContext.Provider>
  );
}

function OpenGate({ children }: { children: React.ReactNode }) {
  return (
    <SignInGateContext.Provider
      value={{ signedIn: true, ready: true, ensureSignedIn: async () => true, goToSignIn: () => {} }}
    >
      {children}
    </SignInGateContext.Provider>
  );
}
