import type { Metadata } from 'next';
import RouteSkeleton from '@/components/system/RouteSkeleton';

export const metadata: Metadata = { title: 'Products' };

export default function Page() {
  return (
    <RouteSkeleton
      area="Seller"
      title="Products"
      description="This seller's catalogue. Every query is filtered by seller_id."
      dependsOn={['Catalog repository']}
    />
  );
}
