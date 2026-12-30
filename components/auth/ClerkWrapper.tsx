import { ClerkProvider } from '@clerk/nextjs';
import { dark } from '@clerk/themes';
import { isClerkConfigured } from '@/core/security/clerk-session';

/**
 * Clerk, mounted only when it is configured.
 *
 * ── Why the provider is conditional ────────────────────────────────────────
 * `ClerkProvider` throws when the publishable key is missing, which would
 * take down every page of a deployment where Clerk has not been set up yet —
 * including the admin, which does not need Clerk to work. Rendering the
 * children bare in that case means the shop keeps running and only the
 * Clerk-specific controls are absent, which is the honest degradation.
 *
 * ── Why the appearance is set here ─────────────────────────────────────────
 * Clerk's default is a light card, and this storefront is black. Passing the
 * dark base theme once at the provider means every Clerk surface — sign in,
 * sign up, the user button — inherits it, rather than each being themed at
 * its own call site and drifting.
 */
export default function ClerkWrapper({ children }: { children: React.ReactNode }) {
  if (!isClerkConfigured()) return <>{children}</>;

  return (
    <ClerkProvider
      appearance={{
        // Clerk v7 renamed `baseTheme` to `theme`.
        theme: dark,
        // Only the accent and the corner radius are overridden; the dark
        // base theme already carries sensible text and surface colours, and
        // naming each one here is how a theme drifts out of step with the
        // library that defines them.
        variables: {
          colorPrimary: '#E10600',
          borderRadius: '10px',
        },
      }}
    >
      {children}
    </ClerkProvider>
  );
}
