import type { Metadata } from 'next';
import RouteSkeleton from '@/components/system/RouteSkeleton';

export const metadata: Metadata = { title: 'Inventory' };

export default function Page() {
  return (
    <RouteSkeleton
      area="Admin"
      title="Inventory"
      description="Cross-seller stock view and reconciliation drift report."
      dependsOn={['Reconciliation read model']}
    />
  );
}
