import type { Executor } from '@/core/db/client';
import { log } from '@/core/observability/context';
import { getAddress } from '@/modules/identity/address-service';
import { cheapestDelivery } from '@/modules/shipping/shipping-service';
import { isShiprocketConfigured } from '@/modules/shipping/shiprocket';
import { resolveShipping, type CheckoutPolicy } from './checkout-config';

/**
 * Turning a `courier` shipping policy into a number, for one delivery.
 *
 * Sits between checkout and the courier module so neither has to know about
 * the other: checkout asks "what does delivery cost for this address", and
 * gets back either a priced policy or a reason it could not be priced.
 *
 * ── Why this is its own file ──────────────────────────────────────────────
 * The courier call is HTTP, and `placeOrder` runs inside a database
 * transaction. An external request inside an open transaction holds a
 * connection and a row lock for however long the provider takes to answer,
 * which under load is how a checkout outage starts. So the rate is resolved
 * here, before the transaction opens, and passed in already decided.
 */

export type DeliveryPricing =
  | { priced: true; policy: CheckoutPolicy; courierName: string | null; estimatedDays: string | null }
  | { priced: false; reason: 'not_configured' | 'unserviceable' | 'provider_error'; message: string };

/**
 * Prices delivery for a specific address, if the policy needs it.
 *
 * Any policy that is not `courier` comes back unchanged and `priced: true` —
 * a flat or free policy is already a number and needs nobody's permission.
 */
export async function priceDelivery(
  params: { policy: CheckoutPolicy; userId: string; addressId?: string; itemCount: number },
  exec: Executor,
  env: NodeJS.ProcessEnv = process.env
): Promise<DeliveryPricing> {
  const { policy } = params;

  if (policy.shipping.mode !== 'courier') {
    return { priced: true, policy, courierName: null, estimatedDays: null };
  }

  if (!isShiprocketConfigured(env)) {
    return {
      priced: false,
      reason: 'not_configured',
      message:
        'Delivery pricing comes from the courier, and the courier account is not connected yet.',
    };
  }

  if (!params.addressId) {
    return {
      priced: false,
      reason: 'unserviceable',
      message: 'Choose a delivery address to see the delivery charge.',
    };
  }

  // Scoped by userId inside getAddress; a foreign id is simply not found.
  const address = await getAddress(params.userId, params.addressId, exec);
  if (!address?.postalCode) {
    return {
      priced: false,
      reason: 'unserviceable',
      message: 'That address has no PIN code, so delivery cannot be priced.',
    };
  }

  try {
    const option = await cheapestDelivery(
      { postcode: address.postalCode, itemCount: params.itemCount },
      env
    );

    if (!option) {
      return {
        priced: false,
        reason: 'unserviceable',
        message: `No courier delivers to ${address.postalCode} yet.`,
      };
    }

    return {
      priced: true,
      policy: resolveShipping(policy, option.amount),
      courierName: option.courierName,
      estimatedDays: option.estimatedDays,
    };
  } catch (error) {
    // The provider being down must not become a free delivery. Checkout stops
    // and says so, which is recoverable; a silently zero charge is not.
    log().error('checkout.delivery_quote_failed', {
      error: error instanceof Error ? error.message : String(error),
    });
    return {
      priced: false,
      reason: 'provider_error',
      message: 'We could not get a delivery price just now. Please try again shortly.',
    };
  }
}
