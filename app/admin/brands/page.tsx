import type { Metadata } from 'next';
import RouteSkeleton from '@/components/system/RouteSkeleton';

export const metadata: Metadata = { title: 'Brands' };

export default function Page() {
  return (
    <RouteSkeleton
      area="Admin"
      title="Brands"
      description="Brand management."
      dependsOn={['Brand write service']}
    />
  );
}
