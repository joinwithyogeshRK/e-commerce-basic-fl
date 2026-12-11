import type { Metadata } from 'next';
import RouteSkeleton from '@/components/system/RouteSkeleton';

export const metadata: Metadata = { title: 'Sellers' };

export default function Page() {
  return (
    <RouteSkeleton
      area="Admin"
      title="Sellers"
      description="Seller approval queue and standing."
      dependsOn={['Seller approval service']}
    />
  );
}
