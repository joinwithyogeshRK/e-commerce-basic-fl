import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { db, ensureRoles, resetDatabase, teardown } from '../helpers/db';
import {
  diffRolePermissions,
  isClean,
  obsoleteRoles,
  reconcileRolePermissions,
  usersHoldingRole,
} from '@/core/security/rbac-sync';
import { PERMISSIONS, ROLES } from '@/core/security/rbac';
import { permissions, rolePermissions, roles, userRoles, users } from '@/modules/identity/schema';

/**
 * Drift detection is only worth having if it fails when it should, so each
 * test here manufactures a specific divergence and asserts it is caught.
 */

beforeEach(async () => {
  await resetDatabase();
  // Start from a deliberately empty RBAC table set.
  await db().delete(rolePermissions);
  await db().delete(roles);
  await db().delete(permissions);
});
afterAll(teardown);

async function grantIdFor(roleKey: string, permissionKey: string) {
  const [role] = await db().select().from(roles).where(eq(roles.key, roleKey));
  const [perm] = await db().select().from(permissions).where(eq(permissions.key, permissionKey));
  return { roleId: role?.id, permissionId: perm?.id };
}

describe('drift detection', () => {
  it('reports everything missing when the database is empty', async () => {
    const drift = await diffRolePermissions();

    expect(isClean(drift)).toBe(false);
    expect(drift.missingRoles).toEqual(expect.arrayContaining([ROLES.CATALOG_MANAGER, ROLES.ADMIN]));
    expect(drift.missingPermissions).toContain(PERMISSIONS.PRODUCT_WRITE);
    expect(drift.missing.length).toBeGreaterThan(0);
  });

  it('reports a clean state once reconciled', async () => {
    await reconcileRolePermissions({ apply: true });
    expect(isClean(await diffRolePermissions())).toBe(true);
  });

  it('detects a single revoked grant', async () => {
    await reconcileRolePermissions({ apply: true });

    const { roleId, permissionId } = await grantIdFor(ROLES.ADMIN, PERMISSIONS.PRODUCT_DELETE);
    await db()
      .delete(rolePermissions)
      .where(
        and(eq(rolePermissions.roleId, roleId!), eq(rolePermissions.permissionId, permissionId!))
      );

    const drift = await diffRolePermissions();
    expect(drift.missing).toContainEqual({
      role: ROLES.ADMIN,
      permission: PERMISSIONS.PRODUCT_DELETE,
    });
    expect(isClean(drift)).toBe(false);
  });

  it('detects a stale grant that code no longer defines', async () => {
    await reconcileRolePermissions({ apply: true });

    // A permission the code knows about, granted to a role that should not
    // have it — the shape a privilege escalation would take.
    const { roleId } = await grantIdFor(ROLES.CUSTOMER, PERMISSIONS.PRODUCT_DELETE);
    const [perm] = await db()
      .select()
      .from(permissions)
      .where(eq(permissions.key, PERMISSIONS.PRODUCT_DELETE));

    await db().insert(rolePermissions).values({ roleId: roleId!, permissionId: perm.id });

    const drift = await diffRolePermissions();
    expect(drift.obsolete).toContainEqual({
      role: ROLES.CUSTOMER,
      permission: PERMISSIONS.PRODUCT_DELETE,
    });
  });

  it('reports a role the code no longer defines without touching it', async () => {
    await reconcileRolePermissions({ apply: true });
    await db().insert(roles).values({ key: 'seller', name: 'Seller', isSystem: true });

    const drift = await diffRolePermissions();
    expect(drift.unknownRoles).toContain('seller');
    // An unknown role is not drift to be repaired — only to be reported.
    expect(drift.missing).toHaveLength(0);
    expect(drift.obsolete).toHaveLength(0);
  });
});

describe('reconciliation', () => {
  it('reports without changing anything by default', async () => {
    const result = await reconcileRolePermissions();

    expect(result.applied).toBe(false);
    expect(result.grantsAdded).toBe(0);
    expect(await db().select().from(roles)).toHaveLength(0);
  });

  it('creates roles, permissions and grants when applied', async () => {
    const result = await reconcileRolePermissions({ apply: true });

    expect(result.applied).toBe(true);
    expect(result.grantsAdded).toBeGreaterThan(0);
    expect(isClean(await diffRolePermissions())).toBe(true);
  });

  it('adds a missing grant back', async () => {
    await reconcileRolePermissions({ apply: true });

    const { roleId, permissionId } = await grantIdFor(
      ROLES.CATALOG_MANAGER,
      PERMISSIONS.PRODUCT_PUBLISH
    );
    await db()
      .delete(rolePermissions)
      .where(
        and(eq(rolePermissions.roleId, roleId!), eq(rolePermissions.permissionId, permissionId!))
      );

    const result = await reconcileRolePermissions({ apply: true });
    expect(result.grantsAdded).toBe(1);
    expect(isClean(await diffRolePermissions())).toBe(true);
  });

  it('revokes a stale grant', async () => {
    await reconcileRolePermissions({ apply: true });

    const { roleId } = await grantIdFor(ROLES.CUSTOMER, PERMISSIONS.PRODUCT_DELETE);
    const [perm] = await db()
      .select()
      .from(permissions)
      .where(eq(permissions.key, PERMISSIONS.PRODUCT_DELETE));
    await db().insert(rolePermissions).values({ roleId: roleId!, permissionId: perm.id });

    const result = await reconcileRolePermissions({ apply: true });
    expect(result.grantsRevoked).toBe(1);
    expect(isClean(await diffRolePermissions())).toBe(true);
  });

  it('never revokes grants belonging to a role the code does not define', async () => {
    await reconcileRolePermissions({ apply: true });

    const [legacy] = await db()
      .insert(roles)
      .values({ key: 'seller', name: 'Seller', isSystem: true })
      .returning();
    const [perm] = await db()
      .select()
      .from(permissions)
      .where(eq(permissions.key, PERMISSIONS.PRODUCT_READ_ANY));
    await db().insert(rolePermissions).values({ roleId: legacy.id, permissionId: perm.id });

    await reconcileRolePermissions({ apply: true });

    const survived = await db()
      .select()
      .from(rolePermissions)
      .where(eq(rolePermissions.roleId, legacy.id));
    expect(survived).toHaveLength(1);
  });

  it('is idempotent', async () => {
    await reconcileRolePermissions({ apply: true });
    const second = await reconcileRolePermissions({ apply: true });

    expect(second.grantsAdded).toBe(0);
    expect(second.grantsRevoked).toBe(0);
  });

  it('grants a catalog manager exactly its intended permissions and no more', async () => {
    await reconcileRolePermissions({ apply: true });

    const granted = await db()
      .select({ key: permissions.key })
      .from(rolePermissions)
      .innerJoin(roles, eq(roles.id, rolePermissions.roleId))
      .innerJoin(permissions, eq(permissions.id, rolePermissions.permissionId))
      .where(eq(roles.key, ROLES.CATALOG_MANAGER));

    const keys = new Set(granted.map((g) => g.key));
    expect(keys.has(PERMISSIONS.PRODUCT_WRITE)).toBe(true);
    // Deletion is admin-only; a catalog manager must never receive it.
    expect(keys.has(PERMISSIONS.PRODUCT_DELETE)).toBe(false);
    expect(keys.has(PERMISSIONS.USER_WRITE_ANY)).toBe(false);
  });
});

describe('obsolete role pre-checks', () => {
  it('counts zero holders for a role nobody has', async () => {
    await reconcileRolePermissions({ apply: true });
    await db().insert(roles).values({ key: 'seller', name: 'Seller', isSystem: true });

    expect(await usersHoldingRole('seller')).toBe(0);
    expect(await obsoleteRoles()).toContain('seller');
  });

  it('counts a real holder so a role in use is never reported as safe', async () => {
    await reconcileRolePermissions({ apply: true });
    const [legacy] = await db()
      .insert(roles)
      .values({ key: 'seller', name: 'Seller', isSystem: true })
      .returning();

    const [user] = await db()
      .insert(users)
      .values({ email: 'holder@test.local', status: 'active' })
      .returning();
    await db().insert(userRoles).values({ userId: user.id, roleId: legacy.id });

    expect(await usersHoldingRole('seller')).toBe(1);
  });
});

describe('restoring the suite fixture', () => {
  it('leaves the shared helper able to seed again', async () => {
    await ensureRoles();
    expect(isClean(await diffRolePermissions())).toBe(true);
  });
});
