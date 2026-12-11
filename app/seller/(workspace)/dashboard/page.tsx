import type { Metadata } from 'next';
import RouteSkeleton from '@/components/system/RouteSkeleton';

export const metadata: Metadata = { title: 'Seller dashboard' };

export default function Page() {
  return (
    <RouteSkeleton
      area="Seller"
      title="Seller dashboard"
      description="Sales, fulfilment and stock at a glance, scoped to this seller."
      dependsOn={['Seller analytics read model']}
    />
  );
}
