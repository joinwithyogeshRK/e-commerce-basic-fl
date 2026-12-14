import { z } from 'zod';
import { AppError } from '@/core/errors/app-error';
import { minor, type Minor } from '@/core/money';

/**
 * Shipping and tax policy.
 *
 * ── Why this module exists ─────────────────────────────────────────────────
 * Atlas & Oak has not decided its shipping charges or its tax treatment. The
 * previous `order-service.ts` contained `DEFAULT_TAX_BPS = 800` — an invented
 * 8% applied to every order — and defaulted shipping to zero. Both were
 * placeholders, and both would have produced a payable total the business
 * never agreed to and the customer would have been charged.
 *
 * So checkout is GATED instead. Until both policies are configured
 * explicitly, a quote returns `CHECKOUT_NOT_CONFIGURED` naming exactly what
 * is missing, and no order can be placed. That is the honest behaviour: a
 * blocked checkout is a visible problem, whereas an invented 8% tax is an
 * invisible one that reaches a customer's card.
 *
 * Nothing here guesses. "Unconfigured" is the default, and free shipping and
 * zero tax are things the business must state, not things we assume because
 * nobody told us otherwise.
 */

const shippingModeSchema = z.enum(['unconfigured', 'free', 'flat']);
const taxModeSchema = z.enum(['unconfigured', 'none', 'inclusive', 'exclusive']);

/**
 * Read from the environment rather than a database table: these are a
 * deployment-wide policy, change rarely, and must be auditable in version
 * control alongside the deployment that applied them.
 */
const envSchema = z.object({
  CHECKOUT_SHIPPING_MODE: shippingModeSchema.default('unconfigured'),
  /** Minor units (paise). Required when the mode is `flat`. */
  CHECKOUT_SHIPPING_FLAT_MINOR: z.coerce.number().int().min(0).optional(),
  CHECKOUT_TAX_MODE: taxModeSchema.default('unconfigured'),
  /** Basis points. Required when the mode is `exclusive`. 1800 = 18% GST. */
  CHECKOUT_TAX_BPS: z.coerce.number().int().min(0).max(10_000).optional(),
});

export type ShippingPolicy =
  | { mode: 'unconfigured' }
  | { mode: 'free' }
  | { mode: 'flat'; amount: Minor };

export type TaxPolicy =
  | { mode: 'unconfigured' }
  /** The business has stated that no tax applies. A decision, not a default. */
  | { mode: 'none' }
  /** Prices already include tax; the order records it without adding it. */
  | { mode: 'inclusive'; bps: number }
  /** Tax is added on top of the discounted subtotal. */
  | { mode: 'exclusive'; bps: number };

export type CheckoutPolicy = {
  shipping: ShippingPolicy;
  tax: TaxPolicy;
  /** Everything needed to price an order is present. */
  configured: boolean;
  /** Human-readable list of what is still missing. */
  missing: string[];
};

function readShipping(env: z.infer<typeof envSchema>): {
  policy: ShippingPolicy;
  missing: string[];
} {
  switch (env.CHECKOUT_SHIPPING_MODE) {
    case 'free':
      return { policy: { mode: 'free' }, missing: [] };
    case 'flat':
      if (env.CHECKOUT_SHIPPING_FLAT_MINOR === undefined) {
        return {
          policy: { mode: 'unconfigured' },
          missing: ['CHECKOUT_SHIPPING_FLAT_MINOR is required when CHECKOUT_SHIPPING_MODE=flat'],
        };
      }
      return {
        policy: { mode: 'flat', amount: minor(env.CHECKOUT_SHIPPING_FLAT_MINOR) },
        missing: [],
      };
    default:
      return {
        policy: { mode: 'unconfigured' },
        missing: [
          'Shipping policy is not set. Define CHECKOUT_SHIPPING_MODE (free | flat) and, for flat, CHECKOUT_SHIPPING_FLAT_MINOR.',
        ],
      };
  }
}

function readTax(env: z.infer<typeof envSchema>): { policy: TaxPolicy; missing: string[] } {
  switch (env.CHECKOUT_TAX_MODE) {
    case 'none':
      return { policy: { mode: 'none' }, missing: [] };
    case 'inclusive':
    case 'exclusive':
      if (env.CHECKOUT_TAX_BPS === undefined) {
        return {
          policy: { mode: 'unconfigured' },
          missing: [
            `CHECKOUT_TAX_BPS is required when CHECKOUT_TAX_MODE=${env.CHECKOUT_TAX_MODE}`,
          ],
        };
      }
      return {
        policy: { mode: env.CHECKOUT_TAX_MODE, bps: env.CHECKOUT_TAX_BPS },
        missing: [],
      };
    default:
      return {
        policy: { mode: 'unconfigured' },
        missing: [
          'Tax policy is not set. Define CHECKOUT_TAX_MODE (none | inclusive | exclusive) and, for inclusive/exclusive, CHECKOUT_TAX_BPS.',
        ],
      };
  }
}

/**
 * Resolves the policy for the current deployment.
 *
 * Read per call rather than frozen at import so a test can exercise both the
 * configured and the unconfigured path without reloading modules.
 */
export function getCheckoutPolicy(source: NodeJS.ProcessEnv = process.env): CheckoutPolicy {
  const parsed = envSchema.safeParse(source);

  if (!parsed.success) {
    return {
      shipping: { mode: 'unconfigured' },
      tax: { mode: 'unconfigured' },
      configured: false,
      missing: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
    };
  }

  const shipping = readShipping(parsed.data);
  const tax = readTax(parsed.data);
  const missing = [...shipping.missing, ...tax.missing];

  return {
    shipping: shipping.policy,
    tax: tax.policy,
    configured: missing.length === 0,
    missing,
  };
}

/**
 * Refuses rather than guessing.
 *
 * This is a server configuration gap, not a customer mistake.
 */
export function requireConfiguredCheckout(policy: CheckoutPolicy): void {
  if (policy.configured) return;
  // DEPENDENCY_UNAVAILABLE (503) is the existing code for "the server is not
  // in a position to do this". A 4xx would tell the shopper they did
  // something wrong, when the gap is ours.
  throw new AppError(
    'DEPENDENCY_UNAVAILABLE',
    'Checkout is not available yet: shipping and tax policy have not been configured.',
    { details: { missing: policy.missing } }
  );
}
