import type { Metadata } from 'next';
import RouteSkeleton from '@/components/system/RouteSkeleton';

export const metadata: Metadata = { title: 'Seller settings' };

export default function Page() {
  return (
    <RouteSkeleton
      area="Seller"
      title="Seller settings"
      description="Business details and payout configuration."
      dependsOn={['Seller profile service']}
    />
  );
}
