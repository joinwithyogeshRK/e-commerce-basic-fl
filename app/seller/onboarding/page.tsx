import type { Metadata } from 'next';
import RouteSkeleton from '@/components/system/RouteSkeleton';

export const metadata: Metadata = { title: 'Become a seller' };

export default function Page() {
  return (
    <RouteSkeleton
      area="Seller"
      title="Become a seller"
      description="Seller application and approval flow."
      dependsOn={['Seller onboarding service']}
    />
  );
}
