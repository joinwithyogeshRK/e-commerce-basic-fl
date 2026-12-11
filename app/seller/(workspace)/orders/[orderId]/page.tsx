import type { Metadata } from 'next';
import RouteSkeleton from '@/components/system/RouteSkeleton';

export const metadata: Metadata = { title: 'Order detail' };

export default function Page() {
  return (
    <RouteSkeleton
      area="Seller"
      title="Order detail"
      description="A single order's lines for this seller only."
      dependsOn={['Order read model']}
    />
  );
}
