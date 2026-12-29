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

const shippingModeSchema = z.enum(['unconfigured', 'free', 'flat', 'courier']);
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

/**
 * The same policy, as an operator can save it from the admin screens.
 *
 * Every field is optional and each falls back to its environment variable
 * independently, so a shop can take tax into the database the day it
 * registers for GST without also having to restate its delivery charge.
 */
export const checkoutPolicyOverrideSchema = z.object({
  shippingMode: shippingModeSchema.optional(),
  /** Minor units. Required when `shippingMode` is `flat`. */
  shippingFlatMinor: z.number().int().min(0).optional(),
  taxMode: taxModeSchema.optional(),
  /** Basis points. 500 = 5%. Required when the mode charges tax. */
  taxBps: z.number().int().min(0).max(10_000).optional(),
});

export type CheckoutPolicyOverride = z.infer<typeof checkoutPolicyOverrideSchema>;

export type ShippingPolicy =
  | { mode: 'unconfigured' }
  | { mode: 'free' }
  | { mode: 'flat'; amount: Minor }
  /**
   * The courier quotes it.
   *
   * Configured, but not yet priced: the amount depends on where the parcel is
   * going and how big it is, so it cannot be known until there is an address.
   * `resolveShipping` turns this into a `flat` amount for a specific delivery,
   * and `computeTotals` refuses to price an unresolved one rather than
   * quietly charging zero.
   */
  | { mode: 'courier' };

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
  /**
   * The currency the shipping amount is denominated in.
   *
   * `ShippingPolicy.flat.amount` is a bare `Minor`, and `Minor` deliberately
   * carries no currency — it is an integer count of the smallest unit,
   * whatever that unit happens to be. That is fine until a flat charge
   * configured as 9900 (₹99) is added to a bag priced in dollars, which
   * produces an order reading "$88.00 + $99.00 = $187.00". Twelve orders in
   * this database look exactly like that.
   *
   * So the policy now says which currency its amount is in, and
   * `computeTotals` refuses a bag that disagrees.
   */
  currency: string;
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
    case 'courier':
      // Nothing more to configure here — the courier account is configured
      // separately, and `SHIPROCKET_*` missing is reported by that module
      // rather than duplicated into the checkout policy.
      return { policy: { mode: 'courier' }, missing: [] };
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
          'Shipping policy is not set. Define CHECKOUT_SHIPPING_MODE (free | flat | courier) and, for flat, CHECKOUT_SHIPPING_FLAT_MINOR.',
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
export function getCheckoutPolicy(
  source: NodeJS.ProcessEnv = process.env,
  override?: CheckoutPolicyOverride | null
): CheckoutPolicy {
  const parsed = envSchema.safeParse(source);

  if (!parsed.success) {
    return {
      shipping: { mode: 'unconfigured' },
      tax: { mode: 'unconfigured' },
      currency: source.STORE_CURRENCY?.trim() || 'INR',
      configured: false,
      missing: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
    };
  }

  // A saved setting wins over the deployed variable, field by field. An
  // absent field is not a decision, so it falls through rather than
  // overwriting the environment with undefined.
  const effective: z.infer<typeof envSchema> = {
    CHECKOUT_SHIPPING_MODE: override?.shippingMode ?? parsed.data.CHECKOUT_SHIPPING_MODE,
    CHECKOUT_SHIPPING_FLAT_MINOR:
      override?.shippingFlatMinor ?? parsed.data.CHECKOUT_SHIPPING_FLAT_MINOR,
    CHECKOUT_TAX_MODE: override?.taxMode ?? parsed.data.CHECKOUT_TAX_MODE,
    CHECKOUT_TAX_BPS: override?.taxBps ?? parsed.data.CHECKOUT_TAX_BPS,
  };

  const shipping = readShipping(effective);
  const tax = readTax(effective);
  const missing = [...shipping.missing, ...tax.missing];

  return {
    shipping: shipping.policy,
    tax: tax.policy,
    // India-only storefront; the variable exists so the assertion below has
    // something to compare against rather than being hardcoded at the point
    // of use.
    currency: source.STORE_CURRENCY?.trim() || 'INR',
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

/**
 * Fixes a courier policy to one delivery's actual quoted amount.
 *
 * Leaves every other mode alone, so callers can apply it unconditionally.
 * The returned policy is the one that gets priced, which is what keeps the
 * figure a customer was quoted and the figure they are charged the same
 * object rather than two separate lookups that might disagree.
 */
export function resolveShipping(policy: CheckoutPolicy, amount: Minor): CheckoutPolicy {
  if (policy.shipping.mode !== 'courier') return policy;
  return { ...policy, shipping: { mode: 'flat', amount } };
}
