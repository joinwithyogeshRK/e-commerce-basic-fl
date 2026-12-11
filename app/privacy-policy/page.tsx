import type { Metadata } from 'next';
import RouteSkeleton from '@/components/system/RouteSkeleton';

export const metadata: Metadata = { title: 'Privacy policy' };

export default function Page() {
  return (
    <RouteSkeleton
      area="Storefront"
      title="Privacy policy"
      description="Legal content page."
      dependsOn={['Content source']}
    />
  );
}
