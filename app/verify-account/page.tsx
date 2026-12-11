import type { Metadata } from 'next';
import RouteSkeleton from '@/components/system/RouteSkeleton';

export const metadata: Metadata = { title: 'Verify your account' };

export default function Page() {
  return (
    <RouteSkeleton
      area="Auth"
      title="Verify your account"
      description="Consumes an email verification token."
      dependsOn={['Email delivery']}
    />
  );
}
