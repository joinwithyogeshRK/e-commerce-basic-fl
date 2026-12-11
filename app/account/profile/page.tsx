import type { Metadata } from 'next';
import RouteSkeleton from '@/components/system/RouteSkeleton';

export const metadata: Metadata = { title: 'Profile' };

export default function Page() {
  return (
    <RouteSkeleton
      area="Account"
      title="Profile"
      description="Name, phone and locale."
      dependsOn={['Profile service']}
    />
  );
}
