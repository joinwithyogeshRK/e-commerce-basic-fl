import type { Metadata } from 'next';
import RouteSkeleton from '@/components/system/RouteSkeleton';

export const metadata: Metadata = { title: 'Sale' };

export default function Page() {
  return (
    <RouteSkeleton
      area="Storefront"
      title="Sale"
      description="Products whose price is below their compare-at price."
      dependsOn={['Catalog repository']}
    />
  );
}
