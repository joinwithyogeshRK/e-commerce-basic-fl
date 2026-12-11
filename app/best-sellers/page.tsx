import type { Metadata } from 'next';
import RouteSkeleton from '@/components/system/RouteSkeleton';

export const metadata: Metadata = { title: 'Best sellers' };

export default function Page() {
  return (
    <RouteSkeleton
      area="Storefront"
      title="Best sellers"
      description="Ranked by units sold over a rolling window."
      dependsOn={['Order aggregation read model']}
    />
  );
}
