import type { Metadata } from 'next';
import RouteSkeleton from '@/components/system/RouteSkeleton';

export const metadata: Metadata = { title: 'Collection' };

export default function Page() {
  return (
    <RouteSkeleton
      area="Storefront"
      title="Collection"
      description="Curated merchandising collection."
      dependsOn={['Collections schema (not yet modelled)']}
    />
  );
}
