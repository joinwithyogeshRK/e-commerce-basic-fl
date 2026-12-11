import type { Metadata } from 'next';
import RouteSkeleton from '@/components/system/RouteSkeleton';

export const metadata: Metadata = { title: 'Reset your password' };

export default function Page() {
  return (
    <RouteSkeleton
      area="Auth"
      title="Reset your password"
      description="Consumes a single-use reset token."
      dependsOn={['Password reset token schema', 'Email delivery']}
    />
  );
}
