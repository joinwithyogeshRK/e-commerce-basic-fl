import type { Metadata } from 'next';
import RouteSkeleton from '@/components/system/RouteSkeleton';

export const metadata: Metadata = { title: 'Users' };

export default function Page() {
  return (
    <RouteSkeleton
      area="Admin"
      title="Users"
      description="Customer and staff accounts, roles and status."
      dependsOn={['User administration service']}
    />
  );
}
