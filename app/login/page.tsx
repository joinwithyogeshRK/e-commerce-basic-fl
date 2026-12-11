import type { Metadata } from 'next';
import RouteSkeleton from '@/components/system/RouteSkeleton';

export const metadata: Metadata = { title: 'Sign in' };

export default function Page() {
  return (
    <RouteSkeleton
      area="Auth"
      title="Sign in"
      description="Email and password sign-in. The API endpoint POST /api/v1/auth/login is implemented and tested; this screen is the UI for it."
      dependsOn={['Auth UI']}
    />
  );
}
