import type { Metadata } from 'next';
import RouteSkeleton from '@/components/system/RouteSkeleton';

export const metadata: Metadata = { title: 'Returns' };

export default function Page() {
  return (
    <RouteSkeleton
      area="Account"
      title="Returns"
      description="Return requests and their status."
      dependsOn={['Returns service']}
    />
  );
}
