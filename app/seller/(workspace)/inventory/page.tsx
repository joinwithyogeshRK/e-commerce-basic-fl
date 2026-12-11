import type { Metadata } from 'next';
import RouteSkeleton from '@/components/system/RouteSkeleton';

export const metadata: Metadata = { title: 'Inventory' };

export default function Page() {
  return (
    <RouteSkeleton
      area="Seller"
      title="Inventory"
      description="Stock levels and adjustments. Writes go through the inventory service so the ledger stays consistent."
      dependsOn={['Inventory write UI']}
    />
  );
}
