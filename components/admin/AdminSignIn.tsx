import Link from 'next/link';
import PhoneAuthForm from '@/components/auth/PhoneAuthForm';

/**
 * Admin entry point.
 *
 * Staff authenticate with the same phone + OTP flow as customers — there is
 * exactly one authentication system. What separates an administrator from a
 * customer is the role grant resolved server-side after verification, never a
 * different login form or a privileged credential.
 */
export default function AdminSignIn({ reason }: { reason?: 'forbidden' }) {
  return (
    <div>
      {reason === 'forbidden' && (
        <div className="shell pt-10">
          <p className="mx-auto max-w-[420px] rounded-xl border border-sale/30 bg-sale/5 px-4 py-3 text-center text-[13px] text-sale">
            That account does not have administrator access.
          </p>
        </div>
      )}

      <PhoneAuthForm
        next="/admin"
        heading="Staff sign in"
        blurb="Enter your registered mobile number. Administrator access is granted by role, not by a separate password."
      />

      <p className="shell -mt-6 pb-10 text-center text-[12px] text-ink-muted">
        <Link href="/" className="underline underline-offset-2 hover:text-ink">
          Back to the storefront
        </Link>
      </p>
    </div>
  );
}
