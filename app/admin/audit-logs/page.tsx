import type { Metadata } from 'next';
import RouteSkeleton from '@/components/system/RouteSkeleton';

export const metadata: Metadata = { title: 'Audit logs' };

export default function Page() {
  return (
    <RouteSkeleton
      area="Admin"
      title="Audit logs"
      description="Append-only record of privileged actions. The table and writer exist; this is the viewer."
      dependsOn={['Audit log viewer']}
    />
  );
}
