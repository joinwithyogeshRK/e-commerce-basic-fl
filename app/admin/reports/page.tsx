import type { Metadata } from 'next';
import RouteSkeleton from '@/components/system/RouteSkeleton';

export const metadata: Metadata = { title: 'Reports' };

export default function Page() {
  return (
    <RouteSkeleton
      area="Admin"
      title="Reports"
      description="Revenue, best-selling products and stock reports."
      dependsOn={['Reporting read models']}
    />
  );
}
