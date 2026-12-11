import type { Metadata } from 'next';
import RouteSkeleton from '@/components/system/RouteSkeleton';

export const metadata: Metadata = { title: 'Promotions' };

export default function Page() {
  return (
    <RouteSkeleton
      area="Admin"
      title="Promotions"
      description="Coupons and campaigns."
      dependsOn={['Promotion engine']}
    />
  );
}
