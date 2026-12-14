import type { Metadata } from 'next';
import RouteSkeleton from '@/components/system/RouteSkeleton';

export const metadata: Metadata = { title: 'Delivery address' };

export default function Page() {
  return (
    <RouteSkeleton
      area="Checkout"
      title="Delivery address"
      description="Step 1 of checkout."
      dependsOn={['Checkout orchestration']}
    />
  );
}
