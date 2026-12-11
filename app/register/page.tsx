import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import PhoneAuthForm from '@/components/auth/PhoneAuthForm';
import { getPrincipal, isDatabaseConfigured } from '@/core/security/guards';
import AuthUnavailable from '@/components/auth/AuthUnavailable';

export const metadata: Metadata = { title: 'Create an account' };
export const dynamic = 'force-dynamic';

/**
 * Registration uses the identical flow as sign-in.
 *
 * There is no separate account-creation endpoint: a number that has never been
 * seen is provisioned on its first successful verification. Having two
 * endpoints would mean one of them could reveal whether a number is already
 * registered, which is exactly the enumeration oracle we are avoiding.
 */
export default async function RegisterPage() {
  if (!isDatabaseConfigured()) return <AuthUnavailable />;

  const principal = await getPrincipal();
  if (principal) redirect('/account');

  return (
    <PhoneAuthForm
      heading="Create your account"
      blurb="Enter your mobile number and we will text you a code. No password, no email required."
    />
  );
}
