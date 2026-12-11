/**
 * Idempotent seed.
 *
 * Reconciles the RBAC catalogue from code into the database and creates the
 * minimum rows a developer needs to exercise the system. Safe to re-run: every
 * write is an upsert keyed on a natural unique column.
 */
import '@/core/config/load-env';
import { eq } from 'drizzle-orm';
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
import { normalisePhone } from '@/core/security/phone';
import { phoneIdentities } from '@/core/db/schema';

/**
 * The development administrator is identified by a phone number, like every
 * other account. No password is seeded because no password exists anywhere in
 * this system. Signing in means requesting an OTP for this number — the
 * console SMS adapter prints the code to the server log.
 */
const DEV_ADMIN_PHONE = process.env.SEED_ADMIN_PHONE ?? '+919876543210';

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
  const phone = normalisePhone(DEV_ADMIN_PHONE);

  const [existingIdentity] = await db
    .select({ userId: phoneIdentities.userId })
    .from(phoneIdentities)
    .where(eq(phoneIdentities.phoneE164, phone.e164))
    .limit(1);

  let adminId: string;
  if (existingIdentity) {
    adminId = existingIdentity.userId;
    await db.update(users).set({ status: 'active' }).where(eq(users.id, adminId));
  } else {
    const [created] = await db
      .insert(users)
      .values({ status: 'active' })
      .returning({ id: users.id });
    adminId = created.id;

    await db.insert(phoneIdentities).values({
      userId: adminId,
      phoneE164: phone.e164,
      countryCode: phone.countryCode,
      verifiedAt: new Date(),
      isPrimary: true,
    });
  }

  await db
    .insert(userProfiles)
    .values({ userId: adminId, firstName: 'Atlas', lastName: 'Admin' })
    .onConflictDoNothing();

  const superAdminRole = roleByKey.get(ROLES.SUPER_ADMIN);
  if (superAdminRole) {
    await db
      .insert(userRoles)
      .values({ userId: adminId, roleId: superAdminRole })
      .onConflictDoNothing();
  }
  console.log(`[seed] admin ready: ${phone.e164} (sign in with an OTP)`);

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
