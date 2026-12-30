import type { Metadata } from 'next';
import Link from 'next/link';
import { SignUp } from '@clerk/nextjs';
import { isClerkConfigured } from '@/core/security/clerk-session';

export const metadata: Metadata = { title: 'Create an account' };
export const dynamic = 'force-dynamic';

/**
 * Create an account.
 *
 * ── Why the catch-all segment ──────────────────────────────────────────────
 * Clerk routes its own sub-steps — verification, factor two, password reset
 * — as child paths of this one. Without `[[...sign-up]]` those are 404s and
 * the flow dead-ends halfway through, which looks like the form is broken.
 *
 * ── Why there is a fallback at all ─────────────────────────────────────────
 * The keys may not be set. A page that throws in that case takes the route
 * down and tells the operator nothing; this says exactly what is missing.
 */
export default function SignUpPage() {
  if (!isClerkConfigured()) {
    return (
      <div className="shell flex min-h-[60vh] flex-col items-center justify-center py-20 text-center">
        <h1 className="font-display text-[clamp(1.8rem,4vw,2.4rem)] font-bold uppercase text-ink-bright">
          Sign-in is not configured
        </h1>
        <p className="mt-4 max-w-md font-sans text-[14px] leading-relaxed text-ink-dim">
          Clerk has no keys on this deployment. Set
          <code className="mx-1 rounded-sm bg-surface-2 px-1.5 py-0.5 text-[12.5px]">
            NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY
          </code>
          and
          <code className="mx-1 rounded-sm bg-surface-2 px-1.5 py-0.5 text-[12.5px]">
            CLERK_SECRET_KEY
          </code>
          to switch it on.
        </p>
        <Link href="/" className="btn-ghost mt-8">
          Back to the shop
        </Link>
      </div>
    );
  }

  return (
    <div className="shell flex min-h-[70vh] items-center justify-center py-16">
      <SignUp
        // Where to land afterwards. A shopper who signed in to check out
        // should not be dropped on the home page to find their bag again.
        fallbackRedirectUrl="/"
        signInUrl="/sign-in"
      />
    </div>
  );
}
