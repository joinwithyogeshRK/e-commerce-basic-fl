import type { Metadata } from 'next';
import RouteSkeleton from '@/components/system/RouteSkeleton';

export const metadata: Metadata = { title: 'Forgot your password' };

export default function Page() {
  return (
    <RouteSkeleton
      area="Auth"
      title="Forgot your password"
      description="Requests a reset link."
      dependsOn={['Email delivery (explicitly out of scope this phase)']}
    />
  );
}
