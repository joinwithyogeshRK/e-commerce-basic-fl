import type { Metadata } from 'next';
import RouteSkeleton from '@/components/system/RouteSkeleton';

export const metadata: Metadata = { title: 'New arrivals' };

export default function Page() {
  return (
    <RouteSkeleton
      area="Storefront"
      title="New arrivals"
      description="Recently published products across the catalogue."
      dependsOn={['Catalog repository']}
    />
  );
}
