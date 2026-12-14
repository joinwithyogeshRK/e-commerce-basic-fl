import type { Metadata } from 'next';
import RouteSkeleton from '@/components/system/RouteSkeleton';

export const metadata: Metadata = { title: 'Terms of service' };

export default function Page() {
  return (
    <RouteSkeleton
      area="Storefront"
      title="Terms of service"
      description="Legal content page."
      dependsOn={['Content source']}
    />
  );
}
