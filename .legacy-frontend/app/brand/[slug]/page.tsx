import type { Metadata } from 'next';
import RouteSkeleton from '@/components/system/RouteSkeleton';

export const metadata: Metadata = { title: 'Brand' };

export default function Page() {
  return (
    <RouteSkeleton
      area="Storefront"
      title="Brand"
      description="Products for a single brand."
      dependsOn={['Catalog repository']}
    />
  );
}
