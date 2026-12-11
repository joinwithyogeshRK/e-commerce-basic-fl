import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getPrincipal } from '@/core/security/guards';

export const metadata: Metadata = { title: 'Signing you in' };
export const dynamic = 'force-dynamic';

/**
 * Post-authentication landing.
 *
 * Reserved for flows that return control from outside the app (an SMS deep
 * link, or a future federated provider). It resolves the session that was
 * already established and routes by role — it never creates a session itself,
 * so it cannot be used to forge one.
 */
function safeNext(value: string | undefined): string | undefined {
  if (!value) return undefined;
  return /^\/(?!\/)[\w\-./?=&%#]*$/.test(value) ? value : undefined;
}

export default async function AuthCallbackPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>;
}) {
  const params = await searchParams;
  const next = safeNext(params.next);
  const principal = await getPrincipal();

  if (!principal) redirect(`/login${next ? `?next=${encodeURIComponent(next)}` : ''}`);
  if (next) redirect(next);

  const roles = principal.roles;
  if (roles.some((r) => ['super_admin', 'admin', 'support'].includes(r))) redirect('/admin');
  if (roles.some((r) => ['seller', 'seller_staff'].includes(r))) redirect('/seller/dashboard');
  redirect('/account');
}
