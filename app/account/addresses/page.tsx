import type { Metadata } from 'next';
import RouteSkeleton from '@/components/system/RouteSkeleton';

export const metadata: Metadata = { title: 'Addresses' };

export default function Page() {
  return (
    <RouteSkeleton
      area="Account"
      title="Addresses"
      description="Saved shipping and billing addresses. The schema enforces one default per type."
      dependsOn={['Address service']}
    />
  );
}
