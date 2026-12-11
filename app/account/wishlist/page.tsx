import type { Metadata } from 'next';
import RouteSkeleton from '@/components/system/RouteSkeleton';

export const metadata: Metadata = { title: 'Wishlist' };

export default function Page() {
  return (
    <RouteSkeleton
      area="Account"
      title="Wishlist"
      description="Saved items."
      dependsOn={['Wishlist service']}
    />
  );
}
