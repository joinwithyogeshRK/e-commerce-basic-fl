import { redirect } from 'next/navigation';

/**
 * Historical path.
 *
 * Order history now lives under /account, alongside addresses and profile.
 * Redirecting rather than deleting keeps any existing link working.
 */
export default function LegacyOrdersPage() {
  redirect('/account/orders');
}
