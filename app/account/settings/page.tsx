import type { Metadata } from 'next';
import RouteSkeleton from '@/components/system/RouteSkeleton';

export const metadata: Metadata = { title: 'Settings' };

export default function Page() {
  return (
    <RouteSkeleton
      area="Account"
      title="Settings"
      description="Password, sessions and notification preferences."
      dependsOn={['Session management UI']}
    />
  );
}
