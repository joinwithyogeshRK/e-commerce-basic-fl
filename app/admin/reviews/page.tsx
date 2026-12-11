import type { Metadata } from 'next';
import RouteSkeleton from '@/components/system/RouteSkeleton';

export const metadata: Metadata = { title: 'Reviews' };

export default function Page() {
  return (
    <RouteSkeleton
      area="Admin"
      title="Reviews"
      description="Review moderation queue."
      dependsOn={['Review moderation service']}
    />
  );
}
