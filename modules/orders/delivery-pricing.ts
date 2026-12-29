import type { Executor } from '@/core/db/client';

import { type CheckoutPolicy } from './checkout-config';

/**
 * Turning a shipping policy into a number, for one delivery.
 *
 * ── Why there is no courier call here any more ─────────────────────────────
 * Delivery used to be priced by asking Shiprocket for a live rate. That has
 * been removed along with the rest of the API integration: shipments are now
 * booked by hand in Shiprocket's own dashboard, so there is no account
 * connected for this to ask, and a module that pretends to quote would be
 * quoting from nothing.
 *
 * A `courier` policy therefore cannot be priced. It is refused with a
 * message that says so, rather than falling through to zero — charging
 * nothing for carriage because nobody could price it is exactly the quiet
 * failure the checkout module exists to prevent. The store runs on `flat`.
 */

export type DeliveryPricing =
  | { priced: true; policy: CheckoutPolicy; courierName: string | null; estimatedDays: string | null }
  | { priced: false; reason: 'not_configured' | 'unserviceable' | 'provider_error'; message: string };

export async function priceDelivery(
  params: { policy: CheckoutPolicy; userId: string; addressId?: string; itemCount: number },
  _exec: Executor,
  _env: NodeJS.ProcessEnv = process.env
): Promise<DeliveryPricing> {
  const { policy } = params;

  // Flat and free are already numbers and need nobody's permission.
  if (policy.shipping.mode !== 'courier') {
    return { priced: true, policy, courierName: null, estimatedDays: null };
  }

  return {
    priced: false,
    reason: 'not_configured',
    message:
      'Delivery is set to be quoted by a courier, but shipments are booked manually and there is no courier to quote. Set a flat delivery charge in Settings.',
  };
}
