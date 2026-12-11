import { requireUser } from '@/core/security/guards';

/**
 * Outer seller boundary: authentication only.
 *
 * The seller *permission* check lives in the (workspace) group below, so that
 * /seller/onboarding stays reachable for a signed-in user who does not yet
 * have a seller account. Guarding both here would redirect onboarding to
 * itself forever.
 */
export const dynamic = 'force-dynamic';

export default async function SellerLayout({ children }: { children: React.ReactNode }) {
  await requireUser('/seller');
  return <>{children}</>;
}
