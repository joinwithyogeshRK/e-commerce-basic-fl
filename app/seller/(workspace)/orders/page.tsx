import type { Metadata } from 'next';
import RouteSkeleton from '@/components/system/RouteSkeleton';

export const metadata: Metadata = { title: 'Orders' };

export default function Page() {
  return (
    <RouteSkeleton
      area="Seller"
      title="Orders"
      description="Order lines belonging to this seller."
      dependsOn={['Order read model']}
    />
  );
}
