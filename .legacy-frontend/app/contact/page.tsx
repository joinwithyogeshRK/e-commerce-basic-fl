import type { Metadata } from 'next';
import RouteSkeleton from '@/components/system/RouteSkeleton';

export const metadata: Metadata = { title: 'Contact' };

export default function Page() {
  return (
    <RouteSkeleton
      area="Storefront"
      title="Contact"
      description="Customer enquiry form routed to client care."
      dependsOn={['Messaging/email module (out of scope this phase)']}
    />
  );
}
