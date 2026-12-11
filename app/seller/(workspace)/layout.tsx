import { redirect } from 'next/navigation';
import { getPrincipal } from '@/core/security/guards';
import { PERMISSIONS } from '@/core/security/rbac';

/**
 * Seller workspace boundary.
 *
 * Requires both a seller permission and at least one seller grant. That grant
 * list is the tenant scope: every query inside this area must filter by a
 * seller id drawn from `principal.sellerIds` — never from a URL parameter,
 * which the caller controls.
 */
export const dynamic = 'force-dynamic';

export default async function SellerWorkspaceLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const principal = await getPrincipal();
  if (!principal) redirect('/login?next=%2Fseller');

  const hasSellerSurface =
    principal.permissions.has(PERMISSIONS.SELLER_READ_OWN) ||
    principal.permissions.has(PERMISSIONS.PRODUCT_WRITE_OWN);

  if (!hasSellerSurface || principal.sellerIds.length === 0) redirect('/seller/onboarding');

  return <>{children}</>;
}
