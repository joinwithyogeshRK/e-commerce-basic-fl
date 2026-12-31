'use client';

import Link from 'next/link';
import { User } from 'lucide-react';
import { Show, UserButton } from '@clerk/nextjs';

/**
 * The account control in the header.
 *
 * ── Why both states are rendered rather than branched on the server ────────
 * `Show` resolves on the client from the Clerk session the provider already
 * holds, so the header does not need to be a dynamic server component to
 * know who is looking at it. The alternative — reading the session
 * server-side — would opt every page that renders a header out of static
 * rendering, which is most of the shop.
 *
 * `Show` rather than `SignedIn`/`SignedOut`: those were removed in Clerk v7
 * (Core 3). They are still exported, and they throw at render time, which
 * is how this was found — during a production build, not in development.
 *
 * ── Why the signed-out branch still points at the account ──────────────────
 * Clerk is one of two front doors; the phone one-time code is the other,
 * and `Show when="signed-out"` only knows about Clerk. A customer signed in
 * by SMS code was shown a "Sign in" icon by the shop they were already
 * signed into. Rather than have the header ask the server who the visitor
 * is — a request on every page load, for a question only this icon has —
 * it links to `/account`, which knows: `requireUser` renders the account
 * for anyone signed in by either door and redirects everyone else to sign
 * in, carrying them back afterwards. One link, correct for both.
 */
export default function AccountControl({ enabled }: { enabled: boolean }) {
  // Clerk not configured: fall back to the account page, which handles its
  // own sign-in. The icon must not simply disappear.
  if (!enabled) {
    return (
      <Link
        href="/account/orders"
        aria-label="Your account"
        className="hidden p-2 text-ink-bright transition-colors hover:text-red sm:block"
      >
        <User size={20} strokeWidth={1.75} />
      </Link>
    );
  }

  return (
    <>
      <Show when="signed-out">
        <Link
          href="/account"
          aria-label="Your account"
          className="hidden p-2 text-ink-bright transition-colors hover:text-red sm:block"
        >
          <User size={20} strokeWidth={1.75} />
        </Link>
      </Show>
      <Show when="signed-in">
        <div className="hidden items-center sm:flex">
          <UserButton
            appearance={{ elements: { avatarBox: 'h-7 w-7' } }}
            userProfileMode="navigation"
            userProfileUrl="/account/profile"
          >
            <UserButton.MenuItems>
              <UserButton.Link
                label="Your orders"
                labelIcon={<User size={14} />}
                href="/account/orders"
              />
            </UserButton.MenuItems>
          </UserButton>
        </div>
      </Show>
    </>
  );
}
