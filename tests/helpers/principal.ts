import { getDb } from '@/core/db/client';
import { eq } from 'drizzle-orm';
import { permissions, rolePermissions, roles, userRoles, users } from '@/modules/identity/schema';
import type { SessionPrincipal } from '@/core/security/session';

/**
 * Builds the principal for an existing user from its real role grants.
 *
 * Used where a service is called directly but the audit trail must still
 * record a genuine actor — resolving the permissions from the database rather
 * than hand-writing them keeps the fixture honest.
 */
export async function getPrincipalForTest(userId: string): Promise<SessionPrincipal> {
  const db = getDb();

  const [user] = await db.select().from(users).where(eq(users.id, userId)).limit(1);

  const grants = await db
    .select({ roleKey: roles.key, permissionKey: permissions.key })
    .from(userRoles)
    .innerJoin(roles, eq(roles.id, userRoles.roleId))
    .leftJoin(rolePermissions, eq(rolePermissions.roleId, roles.id))
    .leftJoin(permissions, eq(permissions.id, rolePermissions.permissionId))
    .where(eq(userRoles.userId, userId));

  return {
    sessionId: 'test-session',
    userId,
    phoneE164: null,
    email: user?.email ?? null,
    status: user?.status ?? 'active',
    roles: [...new Set(grants.map((g) => g.roleKey).filter((v): v is string => !!v))],
    permissions: new Set(grants.map((g) => g.permissionKey).filter((v): v is string => !!v)),
  };
}
