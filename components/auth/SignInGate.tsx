'use client';

import { createContext, useCallback, useContext } from 'react';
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
 */

type Gate = {
  /** False only when Clerk is on and nobody is signed in. */
  signedIn: boolean;
  /** True once Clerk has answered; until then `signedIn` is not meaningful. */
  ready: boolean;
  /** Sends the visitor to sign in and back to where they were. */
  goToSignIn: () => void;
};

const SignInGateContext = createContext<Gate>({
  signedIn: true,
  ready: true,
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

  const goToSignIn = useCallback(() => {
    // Carry where they were, so a shopper who was told to sign in lands back
    // on the product they were adding rather than the home page.
    router.push(`/sign-in?redirect_url=${encodeURIComponent(pathname || '/')}`);
  }, [router, pathname]);

  return (
    <SignInGateContext.Provider
      value={{ signedIn: Boolean(isSignedIn), ready: isLoaded, goToSignIn }}
    >
      {children}
    </SignInGateContext.Provider>
  );
}

function OpenGate({ children }: { children: React.ReactNode }) {
  return (
    <SignInGateContext.Provider value={{ signedIn: true, ready: true, goToSignIn: () => {} }}>
      {children}
    </SignInGateContext.Provider>
  );
}
