import type { Metadata } from 'next';
import RouteSkeleton from '@/components/system/RouteSkeleton';

export const metadata: Metadata = { title: 'Categories' };

export default function Page() {
  return (
    <RouteSkeleton
      area="Admin"
      title="Categories"
      description="Category tree management."
      dependsOn={['Category write service']}
    />
  );
}
