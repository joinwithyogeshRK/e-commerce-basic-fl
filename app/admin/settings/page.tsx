import type { Metadata } from 'next';
import RouteSkeleton from '@/components/system/RouteSkeleton';

export const metadata: Metadata = { title: 'Platform settings' };

export default function Page() {
  return (
    <RouteSkeleton
      area="Admin"
      title="Platform settings"
      description="Tax rates, commission defaults, feature flags."
      dependsOn={['Settings store']}
    />
  );
}
