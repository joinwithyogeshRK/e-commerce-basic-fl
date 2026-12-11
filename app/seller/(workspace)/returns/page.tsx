import type { Metadata } from 'next';
import RouteSkeleton from '@/components/system/RouteSkeleton';

export const metadata: Metadata = { title: 'Returns' };

export default function Page() {
  return (
    <RouteSkeleton
      area="Seller"
      title="Returns"
      description="Return requests against this seller."
      dependsOn={['Returns service']}
    />
  );
}
