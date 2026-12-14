import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import PhoneAuthForm from '@/components/auth/PhoneAuthForm';
import { getPrincipal, isDatabaseConfigured } from '@/core/security/guards';
import AuthUnavailable from '@/components/auth/AuthUnavailable';

export const metadata: Metadata = { title: 'Verify your number' };
export const dynamic = 'force-dynamic';

/**
 * Standalone verification entry point.
 *
 * The number is deliberately NOT accepted from the query string: putting it
 * there would leak it into browser history, referrer headers and server logs,
 * and would let an attacker pre-fill a victim's number on a phishing page.
 * Anyone landing here re-enters their number.
 */
export default async function VerifyOtpPage() {
  if (!isDatabaseConfigured()) return <AuthUnavailable />;

  const principal = await getPrincipal();
  if (principal) redirect('/account');

  return (
    <PhoneAuthForm
      heading="Verify your number"
      blurb="Enter the mobile number you are verifying and we will text you a fresh code."
    />
  );
}
