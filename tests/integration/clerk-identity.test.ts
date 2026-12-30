import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { getDb } from '@/core/db/client';
import { users, userRoles, roles } from '@/modules/identity/schema';
import { addresses } from '@/modules/identity/schema';
import {
  principalForClerkUser,
  resolveLocalUser,
  type ClerkIdentity,
} from '@/core/security/clerk-identity';
import { createAddress } from '@/modules/identity/address-service';
import { ROLES } from '@/core/security/rbac';
import { ensureRoles, teardown } from '../helpers/db';

/**
 * Clerk owns authentication; this database still owns authorisation.
 *
 * Phone is no longer a sign-in factor. It is a delivery contact, and the
 * tests below pin both halves of that: an account can exist without one,
 * and an address cannot.
 */

const identity = (over: Partial<ClerkIdentity> = {}): ClerkIdentity => ({
  clerkUserId: `user_${randomUUID().replace(/-/g, '').slice(0, 24)}`,
  email: null,
  phoneE164: null,
  ...over,
});

afterAll(async () => {
  await teardown();
});

describe('a Clerk identity becomes a local account', () => {
  it('creates one on first sight and finds it thereafter', async () => {
    await ensureRoles();
    const who = identity({ email: `first-${randomUUID().slice(0, 8)}@test.local` });

    const first = await resolveLocalUser(who);
    expect(first.created).toBe(true);

    const second = await resolveLocalUser(who);
    expect(second.created).toBe(false);
    expect(second.userId).toBe(first.userId);
  });

  it('grants customer, and only customer', async () => {
    await ensureRoles();
    const { userId } = await resolveLocalUser(identity());

    const granted = await getDb()
      .select({ key: roles.key })
      .from(userRoles)
      .innerJoin(roles, eq(roles.id, userRoles.roleId))
      .where(eq(userRoles.userId, userId));

    expect(granted.map((r) => r.key)).toEqual([ROLES.CUSTOMER]);
  });

  /**
   * The rule that matters most. Clerk metadata is editable from Clerk's own
   * dashboard and travels in a token the browser holds; roles decide who can
   * read every customer's address. Nothing from Clerk may influence them.
   */
  it('ignores anything Clerk says about privileges', async () => {
    await ensureRoles();
    const who = {
      ...identity(),
      // Shapes a caller might hope are honoured. None are read.
      role: 'super_admin',
      publicMetadata: { role: 'admin', permissions: ['orders:order.write_any'] },
    } as unknown as ClerkIdentity;

    const principal = await principalForClerkUser(who);
    expect(principal.roles).toEqual([ROLES.CUSTOMER]);
    expect(principal.permissions.has('orders:order.write_any')).toBe(false);
  });

  it('adopts an existing account with the same email rather than splitting it', async () => {
    await ensureRoles();
    const email = `adopt-${randomUUID().slice(0, 8)}@test.local`;

    const [legacy] = await getDb()
      .insert(users)
      .values({ email, status: 'active' })
      .returning({ id: users.id });

    const { userId, created } = await resolveLocalUser(identity({ email }));

    expect(created).toBe(false);
    expect(userId).toBe(legacy.id);

    const [row] = await getDb()
      .select({ clerkUserId: users.clerkUserId })
      .from(users)
      .where(eq(users.id, legacy.id));
    expect(row.clerkUserId).toBeTruthy();
  });

  /**
   * Clerk enforces one account per verified email, so two Clerk identities
   * sharing one address should not occur. If it somehow does, the email
   * index refuses it — and the failure must say what actually happened
   * rather than reporting the account as missing.
   */
  it('reports an email already claimed, rather than hijacking that account', async () => {
    await ensureRoles();
    const email = `taken-${randomUUID().slice(0, 8)}@test.local`;

    const first = await resolveLocalUser(identity({ email }));
    expect(first.created).toBe(true);

    await expect(resolveLocalUser(identity({ email }))).rejects.toThrow(
      /already used by another account/i
    );
  });

  it('refuses a suspended account even with a valid Clerk session', async () => {
    await ensureRoles();
    const who = identity();
    const { userId } = await resolveLocalUser(who);
    await getDb().update(users).set({ status: 'suspended' }).where(eq(users.id, userId));

    await expect(principalForClerkUser(who)).rejects.toThrow(/not active/i);
  });
});

describe('phone is a delivery contact, not a sign-in factor', () => {
  it('lets an account exist with no phone at all', async () => {
    await ensureRoles();
    const principal = await principalForClerkUser(identity({ email: `nophone-${randomUUID().slice(0, 8)}@test.local` }));

    expect(principal.userId).toBeTruthy();
    expect(principal.phoneE164).toBeNull();
    expect(principal.roles).toContain(ROLES.CUSTOMER);
  });

  /**
   * The other half: the number the courier rings is mandatory. It is
   * collected on the delivery address, which is required to place an order,
   * so an account with no phone still cannot check out without giving one.
   */
  it('refuses a delivery address with no phone', async () => {
    await ensureRoles();
    const { userId } = await resolveLocalUser(identity());

    await expect(
      createAddress(userId, {
        type: 'shipping',
        fullName: 'No Phone',
        line1: '1 Test Road',
        city: 'Mumbai',
        state: 'Maharashtra',
        postalCode: '400001',
      } as never)
    ).rejects.toThrow();
  });

  it('accepts one with a phone, and keeps it on the address', async () => {
    await ensureRoles();
    const { userId } = await resolveLocalUser(identity());

    const address = await createAddress(userId, {
      type: 'shipping',
      fullName: 'Has Phone',
      phone: '9876543210',
      line1: '1 Test Road',
      city: 'Mumbai',
      state: 'Maharashtra',
      postalCode: '400001',
    } as never);

    const [row] = await getDb()
      .select({ phone: addresses.phone })
      .from(addresses)
      .where(eq(addresses.id, address.id));

    expect(row.phone).toBeTruthy();
  });
});
