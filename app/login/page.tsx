import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { Suspense } from 'react';
import PhoneAuthForm from '@/components/auth/PhoneAuthForm';
import { getPrincipal, isDatabaseConfigured } from '@/core/security/guards';
import AuthUnavailable from '@/components/auth/AuthUnavailable';

export const metadata: Metadata = { title: 'Sign in' };
export const dynamic = 'force-dynamic';

/** Only relative, non-protocol-relative paths — never an open redirect. */
function safeNext(value: string | undefined): string | undefined {
  if (!value) return undefined;
  return /^\/(?!\/)[\w\-./?=&%#]*$/.test(value) ? value : undefined;
}

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>;
}) {
  if (!isDatabaseConfigured()) return <AuthUnavailable />;

  const params = await searchParams;
  const next = safeNext(params.next);

  // Already signed in: honour the intended destination rather than looping.
  const principal = await getPrincipal();
  if (principal) redirect(next ?? '/account');

  return (
    <Suspense>
      <PhoneAuthForm next={next} />
    </Suspense>
  );
}
