import type { Metadata } from 'next';
import RouteSkeleton from '@/components/system/RouteSkeleton';

export const metadata: Metadata = { title: 'Edit product' };

export default function Page() {
  return (
    <RouteSkeleton
      area="Seller"
      title="Edit product"
      description="Edit a product owned by this seller."
      dependsOn={['Catalog write service']}
    />
  );
}
