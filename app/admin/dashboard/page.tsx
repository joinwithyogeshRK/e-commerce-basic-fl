import type { Metadata } from 'next';
import RouteSkeleton from '@/components/system/RouteSkeleton';

export const metadata: Metadata = { title: 'Admin dashboard' };

export default function Page() {
  return (
    <RouteSkeleton
      area="Admin"
      title="Admin dashboard"
      description="Platform-wide operational overview."
      dependsOn={['Reporting read models']}
    />
  );
}
