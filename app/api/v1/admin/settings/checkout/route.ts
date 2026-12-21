import { z } from 'zod';
import { route } from '@/core/http/handler';
import { PERMISSIONS } from '@/core/security/rbac';
import { POLICIES } from '@/core/security/rate-limit';
import { resolveCheckoutPolicy } from '@/modules/platform/store-settings';
import {
  clearCheckoutPolicyOverride,
  readCheckoutPolicyOverride,
  writeCheckoutPolicyOverride,
} from '@/modules/platform/store-settings';
import { checkoutPolicyOverrideSchema } from '@/modules/orders/checkout-config';

export const runtime = 'nodejs';

/**
 * Shipping and tax, as an operator can change them.
 *
 * `PUT` saves an override; `DELETE` removes it so the deployed environment
 * applies again. Both need `SETTINGS_WRITE` — this decides what a customer is
 * charged, so it sits with the permission that governs money, not with the
 * one that governs reading reports.
 */

const bodySchema = checkoutPolicyOverrideSchema
  .refine((v) => v.shippingMode !== 'flat' || typeof v.shippingFlatMinor === 'number', {
    message: 'A flat delivery charge needs an amount.',
    path: ['shippingFlatMinor'],
  })
  .refine(
    (v) => (v.taxMode !== 'inclusive' && v.taxMode !== 'exclusive') || typeof v.taxBps === 'number',
    { message: 'Charging tax needs a rate.', path: ['taxBps'] }
  );

type Body = z.infer<typeof bodySchema>;

/** The policy in force, plus whether it came from the database or the deploy. */
export const GET = route(
  {
    auth: 'required',
    permission: PERMISSIONS.SETTINGS_WRITE,
    rateLimit: POLICIES.readApi,
  },
  async () => {
    const [override, effective] = await Promise.all([
      readCheckoutPolicyOverride(),
      resolveCheckoutPolicy(),
    ]);
    return { override, effective, source: override ? 'database' : 'environment' };
  }
);

export const PUT = route<Body>(
  {
    auth: 'required',
    permission: PERMISSIONS.SETTINGS_WRITE,
    rateLimit: POLICIES.writeApi,
    schemas: { body: bodySchema },
  },
  async ({ body, principal }) => {
    const saved = await writeCheckoutPolicyOverride(body, principal);
    return { override: saved, effective: await resolveCheckoutPolicy(), source: 'database' };
  }
);

export const DELETE = route(
  {
    auth: 'required',
    permission: PERMISSIONS.SETTINGS_WRITE,
    rateLimit: POLICIES.writeApi,
  },
  async ({ principal }) => {
    await clearCheckoutPolicyOverride(principal);
    return { override: null, effective: await resolveCheckoutPolicy(), source: 'environment' };
  }
);
