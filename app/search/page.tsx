import type { Metadata } from 'next';
import RouteSkeleton from '@/components/system/RouteSkeleton';

export const metadata: Metadata = { title: 'Search' };

export default function Page() {
  return (
    <RouteSkeleton
      area="Storefront"
      title="Search"
      description="Full-text and faceted search over the product catalogue."
      dependsOn={['Catalog read model', 'Postgres full-text or a search index']}
    />
  );
}
