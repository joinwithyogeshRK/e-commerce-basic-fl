import type { Metadata } from 'next';
import RouteSkeleton from '@/components/system/RouteSkeleton';

export const metadata: Metadata = { title: 'Your account' };

export default function Page() {
  return (
    <RouteSkeleton
      area="Account"
      title="Your account"
      description="Account overview."
      dependsOn={['Account read models']}
    />
  );
}
