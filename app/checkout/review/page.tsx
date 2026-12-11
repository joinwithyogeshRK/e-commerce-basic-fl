import type { Metadata } from 'next';
import RouteSkeleton from '@/components/system/RouteSkeleton';

export const metadata: Metadata = { title: 'Review your order' };

export default function Page() {
  return (
    <RouteSkeleton
      area="Checkout"
      title="Review your order"
      description="Final review before placement. placeOrder() is implemented and tested; this screen drives it."
      dependsOn={['Checkout UI']}
    />
  );
}
