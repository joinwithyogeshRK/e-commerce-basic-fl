import type { Metadata } from 'next';
import RouteSkeleton from '@/components/system/RouteSkeleton';

export const metadata: Metadata = { title: 'Returns' };

export default function Page() {
  return (
    <RouteSkeleton
      area="Admin"
      title="Returns"
      description="Platform-wide returns."
      dependsOn={['Returns service']}
    />
  );
}
