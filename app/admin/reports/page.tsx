import type { Metadata } from 'next';
import RouteSkeleton from '@/components/system/RouteSkeleton';

export const metadata: Metadata = { title: 'Reports' };

export default function Page() {
  return (
    <RouteSkeleton
      area="Admin"
      title="Reports"
      description="Revenue, commission and settlement reports."
      dependsOn={['Reporting read models']}
    />
  );
}
