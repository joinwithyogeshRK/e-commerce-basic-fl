/**
 * Idempotent seed.
 *
 * Reconciles the RBAC catalogue from code into the database and creates the
 * minimum rows a developer needs to exercise the system. Safe to re-run: every
 * write is an upsert keyed on a natural unique column.
 */
import '@/core/config/load-env';
import { eq, sql } from 'drizzle-orm';
import { getDb, closeDb } from '@/core/db/client';
import {
  permissions,
  roles,
  rolePermissions,
  users,
  userProfiles,
  userRoles,
  warehouses,
} from '@/core/db/schema';
import { PERMISSIONS, ROLES, ROLE_PERMISSIONS } from '@/core/security/rbac';
import { hashPassword } from '@/core/security/password';

const DEV_ADMIN_EMAIL = 'admin@atlasandoak.com';
const DEV_ADMIN_PASSWORD = process.env.SEED_ADMIN_PASSWORD ?? 'admin123';

async function main() {
  const db = getDb();
  console.log('[seed] reconciling RBAC catalogue');

  /* ---------- permissions ---------- */
  const permissionKeys = Object.values(PERMISSIONS);
  await db
    .insert(permissions)
    .values(permissionKeys.map((key) => ({ key, description: key })))
    .onConflictDoNothing({ target: permissions.key });

  const permRows = await db.select({ id: permissions.id, key: permissions.key }).from(permissions);
  const permByKey = new Map(permRows.map((p) => [p.key, p.id]));

  /* ---------- roles ---------- */
  const roleKeys = Object.values(ROLES);
  await db
    .insert(roles)
    .values(
      roleKeys.map((key) => ({
        key,
        name: key.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
        isSystem: true,
      }))
    )
    .onConflictDoNothing({ target: roles.key });

  const roleRows = await db.select({ id: roles.id, key: roles.key }).from(roles);
  const roleByKey = new Map(roleRows.map((r) => [r.key, r.id]));

  /* ---------- grants ---------- */
  let grants = 0;
  for (const [roleKey, perms] of Object.entries(ROLE_PERMISSIONS)) {
    const roleId = roleByKey.get(roleKey);
    if (!roleId) continue;
    const values = perms
      .map((p) => permByKey.get(p))
      .filter((id): id is string => !!id)
      .map((permissionId) => ({ roleId, permissionId }));
    if (values.length) {
      await db.insert(rolePermissions).values(values).onConflictDoNothing();
      grants += values.length;
    }
  }
  console.log(`[seed] ${permissionKeys.length} permissions, ${roleKeys.length} roles, ${grants} grants`);

  /* ---------- development administrator ---------- */
  // Mirrors the credentials the existing demo admin UI documents, so that the
  // legacy screens keep working once they move behind real authentication.
  // The uniqueness guarantee is a functional index on lower(email), which
  // ON CONFLICT cannot target by column, so the upsert is done explicitly.
  const passwordHash = await hashPassword(DEV_ADMIN_PASSWORD);
  const [existing] = await db
    .select({ id: users.id })
    .from(users)
    .where(sql`lower(${users.email}) = lower(${DEV_ADMIN_EMAIL})`)
    .limit(1);

  let admin: { id: string } | undefined;
  if (existing) {
    await db
      .update(users)
      .set({ passwordHash, status: 'active', emailVerifiedAt: new Date() })
      .where(eq(users.id, existing.id));
    admin = existing;
  } else {
    [admin] = await db
      .insert(users)
      .values({
        email: DEV_ADMIN_EMAIL,
        passwordHash,
        status: 'active',
        emailVerifiedAt: new Date(),
      })
      .returning({ id: users.id });
  }

  if (admin) {
    await db
      .insert(userProfiles)
      .values({ userId: admin.id, firstName: 'Atlas', lastName: 'Admin' })
      .onConflictDoNothing();

    const superAdminRole = roleByKey.get(ROLES.SUPER_ADMIN);
    if (superAdminRole) {
      await db
        .insert(userRoles)
        .values({ userId: admin.id, roleId: superAdminRole })
        .onConflictDoNothing();
    }
    console.log(`[seed] admin ready: ${DEV_ADMIN_EMAIL}`);
  }

  /* ---------- default warehouse ---------- */
  await db
    .insert(warehouses)
    .values({ code: 'AO-MAIN', name: 'Atlas & Oak Main Warehouse', city: 'Mumbai' })
    .onConflictDoNothing({ target: warehouses.code });

  console.log('[seed] done');
  await closeDb();
}

main().catch(async (e) => {
  console.error('[seed] FAILED', e);
  process.exit(1);
});
