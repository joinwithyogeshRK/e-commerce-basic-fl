import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { getDb, type Executor } from '@/core/db/client';
import { AppError } from '@/core/errors/app-error';
import { log } from '@/core/observability/context';
import type { SessionPrincipal } from '@/core/security/session';
import { storeSettings } from '@/modules/platform/schema';
import { recordAudit } from '@/modules/platform/audit-service';
import {
  checkoutPolicyOverrideSchema,
  getCheckoutPolicy,
  type CheckoutPolicy,
  type CheckoutPolicyOverride,
} from '@/modules/orders/checkout-config';

/**
 * Settings an operator can change without a deploy.
 *
 * ── Why this exists ────────────────────────────────────────────────────────
 * Tax is the forcing case. An Indian seller below the GST threshold must not
 * charge GST at all; the day they register, they must. Both are correct, a
 * week apart, and neither should require an engineer. The same is true of a
 * delivery charge during a sale.
 *
 * ── What it deliberately does not do ───────────────────────────────────────
 * It does not introduce a default. A missing row means "not set here", which
 * falls through to the environment, and if that is unset too the policy stays
 * unconfigured and checkout refuses to price the order. Making this table the
 * source of truth must not quietly turn "nobody has decided" into "zero".
 *
 * One row, one key, value as JSON. Validated on the way in by the same schema
 * the environment is validated against, so a malformed row cannot reach the
 * totals code by a different door than a malformed variable.
 */

export const CHECKOUT_POLICY_KEY = 'checkout.policy';

/** Shape stored under `checkout.policy`. Mirrors the environment's fields. */
const storedPolicySchema = checkoutPolicyOverrideSchema;

export type StoredCheckoutPolicy = CheckoutPolicyOverride;

/**
 * The stored override, or null when nothing has been saved.
 *
 * Returns null rather than throwing on a malformed row. A settings table that
 * takes the whole shop down because one JSON value drifted is worse than one
 * that falls back to the environment and says so loudly in the log — the
 * environment is the value that was deployed, so it is a safe thing to fall
 * back to.
 */
export async function readCheckoutPolicyOverride(
  exec: Executor = getDb()
): Promise<StoredCheckoutPolicy | null> {
  const d = exec as ReturnType<typeof getDb>;

  const [row] = await d
    .select({ value: storeSettings.value })
    .from(storeSettings)
    .where(eq(storeSettings.key, CHECKOUT_POLICY_KEY))
    .limit(1);

  if (!row) return null;

  const parsed = storedPolicySchema.safeParse(row.value);
  if (!parsed.success) {
    log().error('settings.checkout_policy_invalid', {
      key: CHECKOUT_POLICY_KEY,
      issues: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
    });
    return null;
  }

  return parsed.data;
}

/**
 * Saves the policy and records who changed it.
 *
 * The audit entry carries the previous and next values. This is the number
 * that decides how much tax a customer is charged, so "it was 5% last
 * Tuesday" has to be answerable from the record rather than from memory.
 */
export async function writeCheckoutPolicyOverride(
  next: StoredCheckoutPolicy,
  actor: SessionPrincipal | null,
  exec: Executor = getDb()
): Promise<StoredCheckoutPolicy> {
  const parsed = storedPolicySchema.safeParse(next);
  if (!parsed.success) {
    throw AppError.validation(
      'That checkout policy is not valid.',
      parsed.error.issues.map((i) => ({
        path: i.path.join('.'),
        message: i.message,
        code: i.code,
      }))
    );
  }

  const d = exec as ReturnType<typeof getDb>;
  const previous = await readCheckoutPolicyOverride(d);

  await d
    .insert(storeSettings)
    .values({
      key: CHECKOUT_POLICY_KEY,
      value: parsed.data,
      updatedBy: actor?.userId ?? null,
    })
    .onConflictDoUpdate({
      target: storeSettings.key,
      set: { value: parsed.data, updatedBy: actor?.userId ?? null, updatedAt: new Date() },
    });

  await recordAudit(
    {
      actor,
      action: 'settings.checkout_policy_updated',
      resourceType: 'store_setting',
      changes: { before: previous, after: parsed.data },
    },
    d
  );

  log().info('settings.checkout_policy_updated', {
    taxMode: parsed.data.taxMode,
    taxBps: parsed.data.taxBps,
    shippingMode: parsed.data.shippingMode,
  });

  return parsed.data;
}

/** Clears the override so the deployed environment applies again. */
export async function clearCheckoutPolicyOverride(
  actor: SessionPrincipal | null,
  exec: Executor = getDb()
): Promise<void> {
  const d = exec as ReturnType<typeof getDb>;
  const previous = await readCheckoutPolicyOverride(d);
  if (!previous) return;

  await d.delete(storeSettings).where(eq(storeSettings.key, CHECKOUT_POLICY_KEY));

  await recordAudit(
    {
      actor,
      action: 'settings.checkout_policy_cleared',
      resourceType: 'store_setting',
      changes: { before: previous, after: null },
    },
    d
  );
}

/**
 * The policy actually in force: the saved setting over the deployed variable.
 *
 * This is what pricing should call. `getCheckoutPolicy` on its own now only
 * sees the environment, which is the right answer for a unit test and the
 * wrong one for a live quote.
 */
export async function resolveCheckoutPolicy(exec: Executor = getDb()): Promise<CheckoutPolicy> {
  const override = await readCheckoutPolicyOverride(exec);
  return getCheckoutPolicy(process.env, override);
}

/** Narrow re-export so route handlers validate without reaching into zod. */
export const checkoutPolicyInputSchema: z.ZodType<StoredCheckoutPolicy> = storedPolicySchema;
