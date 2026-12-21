import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { getDb } from '@/core/db/client';
import { auditLogs, storeSettings } from '@/modules/platform/schema';
import { getCheckoutPolicy } from '@/modules/orders/checkout-config';
import {
  CHECKOUT_POLICY_KEY,
  clearCheckoutPolicyOverride,
  readCheckoutPolicyOverride,
  writeCheckoutPolicyOverride,
} from '@/modules/platform/store-settings';
import { ensureRoles, resetDatabase, signedInAs, teardown } from '../helpers/db';
import type { SessionPrincipal } from '@/core/security/session';

/**
 * Operator-editable shipping and tax.
 *
 * The property these protect: moving the policy into a table must not create
 * a route by which a rate nobody set becomes a rate a customer is charged.
 * "Unset" has to keep meaning "refuse to price", exactly as it did when the
 * only source was the environment.
 */

const db = () => getDb();

/**
 * A real administrator, not a made-up id. `store_settings.updated_by` is a
 * foreign key, which is the point — an audit trail pointing at a user who
 * does not exist is not an audit trail.
 */
let actor: SessionPrincipal;

/** An environment with nothing configured, like a fresh deployment. */
const BARE = {} as unknown as NodeJS.ProcessEnv;

/** An environment with a full policy, like a deployment that set both. */
const DEPLOYED = {
  CHECKOUT_SHIPPING_MODE: 'flat',
  CHECKOUT_SHIPPING_FLAT_MINOR: '9900',
  CHECKOUT_TAX_MODE: 'exclusive',
  CHECKOUT_TAX_BPS: '1800',
} as unknown as NodeJS.ProcessEnv;

beforeAll(ensureRoles);
beforeEach(resetDatabase);
// Declared after the reset on purpose: hooks run in declaration order, so an
// administrator created before it would be truncated away again.
beforeEach(async () => {
  const { userId } = await signedInAs('super_admin');
  actor = { userId, roles: ['super_admin'] } as unknown as SessionPrincipal;
});
afterAll(teardown);

describe('an unset policy still refuses to price', () => {
  it('reports nothing stored when the table is empty', async () => {
    expect(await readCheckoutPolicyOverride()).toBeNull();
  });

  it('stays unconfigured when neither the table nor the environment has it', () => {
    const policy = getCheckoutPolicy(BARE, null);
    expect(policy.configured).toBe(false);
    expect(policy.tax.mode).toBe('unconfigured');
    expect(policy.shipping.mode).toBe('unconfigured');
  });

  it('does not let a half-filled override invent the missing half', () => {
    // Tax decided, delivery not. The order still cannot be priced, and the
    // reason names the part that is missing rather than defaulting it to free.
    const policy = getCheckoutPolicy(BARE, { taxMode: 'none' });
    expect(policy.tax.mode).toBe('none');
    expect(policy.shipping.mode).toBe('unconfigured');
    expect(policy.configured).toBe(false);
    expect(policy.missing.join(' ')).toMatch(/shipping/i);
  });

  it('refuses a rate outside the possible range rather than clamping it', async () => {
    await expect(
      writeCheckoutPolicyOverride({ taxMode: 'exclusive', taxBps: 20_000 }, actor)
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });

    await expect(
      writeCheckoutPolicyOverride({ taxMode: 'exclusive', taxBps: -100 }, actor)
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });
});

describe('a saved policy beats the deployed one', () => {
  it('overrides tax while leaving delivery to the environment', async () => {
    // The GST case: registered this morning, so tax changes and nothing else.
    await writeCheckoutPolicyOverride({ taxMode: 'inclusive', taxBps: 500 }, actor);
    const override = await readCheckoutPolicyOverride();

    const policy = getCheckoutPolicy(DEPLOYED, override);
    expect(policy.tax).toEqual({ mode: 'inclusive', bps: 500 });
    // Untouched by the override, so it still comes from the deployment.
    expect(policy.shipping).toEqual({ mode: 'flat', amount: 9900 });
    expect(policy.configured).toBe(true);
  });

  it('can turn tax off entirely, which is not the same as leaving it unset', async () => {
    await writeCheckoutPolicyOverride({ taxMode: 'none' }, actor);
    const policy = getCheckoutPolicy(DEPLOYED, await readCheckoutPolicyOverride());

    // `none` is a decision and prices the order; `unconfigured` refuses to.
    expect(policy.tax.mode).toBe('none');
    expect(policy.configured).toBe(true);
  });

  it('keeps one row however many times it is saved', async () => {
    await writeCheckoutPolicyOverride({ taxMode: 'none' }, actor);
    await writeCheckoutPolicyOverride({ taxMode: 'exclusive', taxBps: 1200 }, actor);

    const rows = await db().select().from(storeSettings).where(eq(storeSettings.key, CHECKOUT_POLICY_KEY));
    expect(rows).toHaveLength(1);
    expect(await readCheckoutPolicyOverride()).toMatchObject({ taxMode: 'exclusive', taxBps: 1200 });
  });

  it('falls back to the environment once the override is cleared', async () => {
    await writeCheckoutPolicyOverride({ taxMode: 'none' }, actor);
    await clearCheckoutPolicyOverride(actor);

    expect(await readCheckoutPolicyOverride()).toBeNull();
    expect(getCheckoutPolicy(DEPLOYED, null).tax).toEqual({ mode: 'exclusive', bps: 1800 });
  });

  it('ignores a row that is not a valid policy rather than pricing from it', async () => {
    await db()
      .insert(storeSettings)
      .values({ key: CHECKOUT_POLICY_KEY, value: { taxMode: 'whatever', taxBps: 'lots' } });

    // A corrupted row must not take the shop down, and must not be guessed
    // at either — it is ignored and the deployed value applies.
    expect(await readCheckoutPolicyOverride()).toBeNull();
    expect(getCheckoutPolicy(DEPLOYED, await readCheckoutPolicyOverride()).configured).toBe(true);
  });
});

describe('who changed the rate is answerable', () => {
  it('records the actor and both values on every save', async () => {
    await writeCheckoutPolicyOverride({ taxMode: 'exclusive', taxBps: 500 }, actor);
    await writeCheckoutPolicyOverride({ taxMode: 'exclusive', taxBps: 1200 }, actor);

    const entries = await db()
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.action, 'settings.checkout_policy_updated'));

    expect(entries).toHaveLength(2);
    const latest = entries.at(-1)!;
    expect(latest.actorUserId).toBe(actor.userId);
    // The previous rate is what makes "it was 5% last Tuesday" answerable.
    expect(latest.changes).toMatchObject({
      before: { taxBps: 500 },
      after: { taxBps: 1200 },
    });
  });

  it('records a clear as well as a save', async () => {
    await writeCheckoutPolicyOverride({ taxMode: 'none' }, actor);
    await clearCheckoutPolicyOverride(actor);

    const [entry] = await db()
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.action, 'settings.checkout_policy_cleared'));
    expect(entry.changes).toMatchObject({ before: { taxMode: 'none' }, after: null });
  });

  it('writes nothing when clearing an override that was never set', async () => {
    await clearCheckoutPolicyOverride(actor);
    const entries = await db()
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.action, 'settings.checkout_policy_cleared'));
    expect(entries).toHaveLength(0);
  });
});
