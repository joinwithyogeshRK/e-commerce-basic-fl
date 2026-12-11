import type { Metadata } from 'next';
import RouteSkeleton from '@/components/system/RouteSkeleton';

export const metadata: Metadata = { title: 'Create an account' };

export default function Page() {
  return (
    <RouteSkeleton
      area="Auth"
      title="Create an account"
      description="Account creation. The service layer is implemented; this screen is the UI for it."
      dependsOn={['Auth UI']}
    />
  );
}
