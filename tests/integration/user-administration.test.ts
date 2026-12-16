import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { getDb } from '@/core/db/client';
import { roles, sessions, userRoles, users } from '@/modules/identity/schema';
import { auditLogs } from '@/modules/platform/schema';
import { createSession } from '@/core/security/session';
import { listUsers, setUserRole, setUserStatus } from '@/modules/identity/user-admin';
import { ROLES } from '@/core/security/rbac';
import { ensureRoles, resetDatabase, teardown } from '../helpers/db';

/**
 * Role and status administration.
 *
 * These are the most dangerous writes in the application: `super_admin`
 * carries every permission including the ability to grant itself again. So
 * most of what follows is about the two refusals that keep a mistake
 * recoverable, and about suspension actually ending a session rather than
 * only saying so in a column.
 */

const db = () => getDb();

async function makeUser(roleKeys: string[] = []) {
  const suffix = randomBytes(5).toString('hex');
  const [user] = await db()
    .insert(users)
    .values({ email: `admin-test-${suffix}@test.local`, status: 'active' })
    .returning({ id: users.id });

  for (const key of roleKeys) {
    const [role] = await db().select().from(roles).where(eq(roles.key, key));
    await db().insert(userRoles).values({ userId: user.id, roleId: role.id });
  }
  return user.id;
}

const roleKeysOf = async (userId: string) =>
  (
    await db()
      .select({ key: roles.key })
      .from(userRoles)
      .innerJoin(roles, eq(roles.id, userRoles.roleId))
      .where(eq(userRoles.userId, userId))
  ).map((r) => r.key);

beforeAll(ensureRoles);
beforeEach(resetDatabase);
afterAll(teardown);

describe('granting a role', () => {
  it('grants it and records who did it', async () => {
    const actor = await makeUser([ROLES.SUPER_ADMIN]);
    const target = await makeUser();

    const result = await setUserRole({
      actorUserId: actor,
      userId: target,
      roleKey: ROLES.SUPPORT,
      grant: true,
    });

    expect(result.roles).toContain(ROLES.SUPPORT);

    const [entry] = await db()
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.resourceId, target));
    expect(entry.action).toBe('user.role_granted');
    expect(entry.actorUserId).toBe(actor);
    expect(entry.changes).toMatchObject({ role: ROLES.SUPPORT });
  });

  it('refuses to let an actor change their own roles', async () => {
    const actor = await makeUser([ROLES.ADMIN]);

    await expect(
      setUserRole({
        actorUserId: actor,
        userId: actor,
        roleKey: ROLES.SUPER_ADMIN,
        grant: true,
      })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });

    // The ordinary shape of privilege escalation: adding a permission to the
    // session you are already holding.
    expect(await roleKeysOf(actor)).not.toContain(ROLES.SUPER_ADMIN);
  });

  it('is idempotent — granting twice leaves one grant and one audit entry', async () => {
    const actor = await makeUser([ROLES.SUPER_ADMIN]);
    const target = await makeUser();

    await setUserRole({ actorUserId: actor, userId: target, roleKey: ROLES.SUPPORT, grant: true });
    await setUserRole({ actorUserId: actor, userId: target, roleKey: ROLES.SUPPORT, grant: true });

    const grants = await db()
      .select()
      .from(userRoles)
      .where(eq(userRoles.userId, target));
    expect(grants).toHaveLength(1);

    const entries = await db().select().from(auditLogs).where(eq(auditLogs.resourceId, target));
    expect(entries).toHaveLength(1);
  });

  it('rejects a role that does not exist', async () => {
    const actor = await makeUser([ROLES.SUPER_ADMIN]);
    const target = await makeUser();
    await expect(
      setUserRole({ actorUserId: actor, userId: target, roleKey: 'wizard', grant: true })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('revoking a role', () => {
  it('refuses to remove the last super admin', async () => {
    const actor = await makeUser([ROLES.SUPER_ADMIN]);
    const onlySuper = await makeUser([ROLES.SUPER_ADMIN]);

    // Two exist, so this one can go.
    await setUserRole({
      actorUserId: actor,
      userId: onlySuper,
      roleKey: ROLES.SUPER_ADMIN,
      grant: false,
    });
    expect(await roleKeysOf(onlySuper)).not.toContain(ROLES.SUPER_ADMIN);

    // `actor` is now the only one left, and cannot be stripped — not even by
    // another administrator, because the result is a store nobody can
    // administer.
    const second = await makeUser([ROLES.ADMIN]);
    await expect(
      setUserRole({
        actorUserId: second,
        userId: actor,
        roleKey: ROLES.SUPER_ADMIN,
        grant: false,
      })
    ).rejects.toMatchObject({ code: 'CONFLICT' });

    expect(await roleKeysOf(actor)).toContain(ROLES.SUPER_ADMIN);
  });

  it('is idempotent when the role was never granted', async () => {
    const actor = await makeUser([ROLES.SUPER_ADMIN]);
    const target = await makeUser();
    const result = await setUserRole({
      actorUserId: actor,
      userId: target,
      roleKey: ROLES.SUPPORT,
      grant: false,
    });
    expect(result.roles).toEqual([]);
    expect(await db().select().from(auditLogs).where(eq(auditLogs.resourceId, target))).toHaveLength(0);
  });
});

describe('suspending an account', () => {
  it('signs the person out everywhere, not just in a column', async () => {
    const actor = await makeUser([ROLES.ADMIN]);
    const target = await makeUser();
    await createSession(target);
    await createSession(target);

    expect(await db().select().from(sessions).where(eq(sessions.userId, target))).toHaveLength(2);

    const result = await setUserStatus({
      actorUserId: actor,
      userId: target,
      status: 'suspended',
      reason: 'fraud review',
    });

    expect(result.sessionsRevoked).toBe(2);
    // A suspension that leaves the cookie working reads as a security control
    // and is not one.
    expect(await db().select().from(sessions).where(eq(sessions.userId, target))).toHaveLength(0);

    const [row] = await db().select().from(users).where(eq(users.id, target));
    expect(row.status).toBe('suspended');

    const [entry] = await db()
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.resourceId, target), eq(auditLogs.action, 'user.suspended')));
    expect(entry.changes).toMatchObject({ from: 'active', to: 'suspended', reason: 'fraud review' });
  });

  it('refuses to let an actor suspend themselves', async () => {
    const actor = await makeUser([ROLES.ADMIN]);
    await expect(
      setUserStatus({ actorUserId: actor, userId: actor, status: 'suspended' })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('refuses to suspend the only super admin', async () => {
    const onlySuper = await makeUser([ROLES.SUPER_ADMIN]);
    const actor = await makeUser([ROLES.ADMIN]);

    await expect(
      setUserStatus({ actorUserId: actor, userId: onlySuper, status: 'suspended' })
    ).rejects.toMatchObject({ code: 'CONFLICT' });

    const [row] = await db().select().from(users).where(eq(users.id, onlySuper));
    expect(row.status).toBe('active');
  });

  it('reinstates without resurrecting the old sessions', async () => {
    const actor = await makeUser([ROLES.ADMIN]);
    const target = await makeUser();
    await createSession(target);

    await setUserStatus({ actorUserId: actor, userId: target, status: 'suspended' });
    await setUserStatus({ actorUserId: actor, userId: target, status: 'active' });

    const [row] = await db().select().from(users).where(eq(users.id, target));
    expect(row.status).toBe('active');
    // They have to sign in again, which is the correct outcome.
    expect(await db().select().from(sessions).where(eq(sessions.userId, target))).toHaveLength(0);
  });
});

describe('the user list', () => {
  it('masks phone numbers', async () => {
    const actor = await makeUser([ROLES.ADMIN]);
    const { phoneIdentities } = await import('@/modules/identity/schema');
    await db().insert(phoneIdentities).values({
      userId: actor,
      phoneE164: '+919876543210',
      countryCode: 'IN',
      verifiedAt: new Date(),
    });

    const result = await listUsers({});
    const row = result.items.find((u) => u.id === actor);

    expect(row?.phone).toBe('+9198*****210');
    // The point of the masking is that the full number never leaves the
    // server, so nothing in the payload should contain it.
    expect(JSON.stringify(result)).not.toContain('9876543210');
  });

  it('filters by role without duplicating multi-role users', async () => {
    await makeUser([ROLES.ADMIN, ROLES.SUPPORT]);
    await makeUser([ROLES.CUSTOMER]);

    const result = await listUsers({ role: ROLES.ADMIN });
    expect(result.items).toHaveLength(1);
    expect(result.total).toBe(1);
    expect(result.items[0].roles).toEqual(expect.arrayContaining([ROLES.ADMIN, ROLES.SUPPORT]));
  });
});
