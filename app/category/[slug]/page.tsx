import type { Metadata } from 'next';
import RouteSkeleton from '@/components/system/RouteSkeleton';

export const metadata: Metadata = { title: 'Category' };

export default function Page() {
  return (
    <RouteSkeleton
      area="Storefront"
      title="Category"
      description="Products within a category subtree, with facets and keyset pagination."
      dependsOn={['Catalog repository', 'Category tree queries']}
    />
  );
}
