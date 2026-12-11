import type { Metadata } from 'next';
import RouteSkeleton from '@/components/system/RouteSkeleton';

export const metadata: Metadata = { title: 'Your reviews' };

export default function Page() {
  return (
    <RouteSkeleton
      area="Account"
      title="Your reviews"
      description="Reviews written by this customer."
      dependsOn={['Review service']}
    />
  );
}
