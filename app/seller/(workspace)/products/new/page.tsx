import type { Metadata } from 'next';
import RouteSkeleton from '@/components/system/RouteSkeleton';

export const metadata: Metadata = { title: 'New product' };

export default function Page() {
  return (
    <RouteSkeleton
      area="Seller"
      title="New product"
      description="Create a product and its variants."
      dependsOn={['Catalog write service']}
    />
  );
}
