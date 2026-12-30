import { NextResponse, type NextRequest } from 'next/server';
import { clerkMiddleware } from '@clerk/nextjs/server';

/**
 * Clerk's middleware, which makes `auth()` available to server code.
 *
 * ── Why it is conditional ──────────────────────────────────────────────────
 * `clerkMiddleware()` throws "Clerk keys are missing from your environment"
 * when they are not set, and middleware runs on every request — so a
 * deployment without keys returns 500 for every page, including the admin,
 * which does not need Clerk at all. That is what happened the first time
 * this was wired up: the entire shop went down because an optional provider
 * was not configured.
 *
 * Clerk is additive here. Without keys the request passes through untouched,
 * the cookie session still resolves, and only the Clerk-specific controls
 * are absent.
 *
 * ── Why nothing is protected here ──────────────────────────────────────────
 * It would be one line to refuse anonymous requests to `/admin`. It
 * deliberately does not, because authorisation in this application is a
 * database question — roles and permissions live in `role_permissions`, and
 * middleware runs on the edge where that table is not reachable. A check
 * here could only ask "is anyone signed in", which is not the question.
 * Every protected page and route already asks the real one on the server.
 */
const configured = Boolean(
  process.env.CLERK_SECRET_KEY && process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY
);

const withClerk = configured ? clerkMiddleware() : null;

export default function middleware(req: NextRequest, event: unknown) {
  if (!withClerk) return NextResponse.next();
  // The signature matches what Clerk expects; the cast keeps this file free
  // of Clerk's internal event type, which is not exported.
  return (withClerk as unknown as (r: NextRequest, e: unknown) => Response)(req, event);
}

export const config = {
  matcher: [
    // Everything except Next internals and static files, plus every API
    // route — the API needs the Clerk session too.
    '/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest|mp4|webm)).*)',
    '/(api|trpc)(.*)',
  ],
};
