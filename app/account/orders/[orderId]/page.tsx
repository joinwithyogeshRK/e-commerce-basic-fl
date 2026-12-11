import type { Metadata } from 'next';
import RouteSkeleton from '@/components/system/RouteSkeleton';

export const metadata: Metadata = { title: 'Order detail' };

export default function Page() {
  return (
    <RouteSkeleton
      area="Account"
      title="Order detail"
      description="A single order. Ownership is checked server-side; a mismatched id returns 404, never 403."
      dependsOn={['Order read model']}
    />
  );
}
