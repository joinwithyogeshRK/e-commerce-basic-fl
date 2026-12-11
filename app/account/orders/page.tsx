import type { Metadata } from 'next';
import RouteSkeleton from '@/components/system/RouteSkeleton';

export const metadata: Metadata = { title: 'Orders' };

export default function Page() {
  return (
    <RouteSkeleton
      area="Account"
      title="Orders"
      description="Order history for the signed-in customer, filtered server-side by ownership."
      dependsOn={['Order read model']}
    />
  );
}
