import type { Metadata } from 'next';
import RouteSkeleton from '@/components/system/RouteSkeleton';

export const metadata: Metadata = { title: 'Seller' };

export default function Page() {
  return (
    <RouteSkeleton
      area="Seller"
      title="Seller"
      description="Seller area entry point."
      dependsOn={['Seller onboarding']}
    />
  );
}
