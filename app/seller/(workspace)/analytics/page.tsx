import type { Metadata } from 'next';
import RouteSkeleton from '@/components/system/RouteSkeleton';

export const metadata: Metadata = { title: 'Analytics' };

export default function Page() {
  return (
    <RouteSkeleton
      area="Seller"
      title="Analytics"
      description="Revenue and conversion for this seller."
      dependsOn={['Analytics read model']}
    />
  );
}
