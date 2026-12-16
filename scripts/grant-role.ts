import '@/core/config/load-env';
import { and, eq } from 'drizzle-orm';
import { closeDb, getDb } from '@/core/db/client';
import { phoneIdentities, roles, userRoles, users } from '@/modules/identity/schema';
import { recordAudit } from '@/modules/platform/audit-service';

/**
 * Grants a role from the command line.
 *
 * ── Why this exists ────────────────────────────────────────────────────────
 * The admin screens require `USER_WRITE_ANY` to grant a role, and a freshly
 * deployed store has nobody holding it. That is a deliberate chicken and egg:
 * the alternative is a hard-coded bootstrap account or a self-service "make
 * me an admin" endpoint, and both are a permanent back door in exchange for a
 * one-off convenience.
 *
 * So the first administrator is made here instead — by someone who already
 * has shell access to the deployment and its database credentials, which is
 * a much stronger thing to require than a password.
 *
 * Usage:
 *   npm run grant -- --phone +919876543210 --role super_admin
 *   npm run grant -- --phone +919876543210 --role admin --revoke
 *
 * The person must have signed in at least once, so there is an account to
 * grant to. Nothing here creates users; an account that can be conjured from
 * a shell is an account that can be conjured by anything that reaches a
 * shell.
 */

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const phone = arg('phone');
  const roleKey = arg('role');
  const revoke = process.argv.includes('--revoke');

  if (!phone || !roleKey) {
    console.error(
      'Usage: npm run grant -- --phone +919876543210 --role super_admin [--revoke]'
    );
    process.exitCode = 1;
    return;
  }

  if (!phone.startsWith('+')) {
    console.error(`Phone must be E.164, starting with "+". Got: ${phone}`);
    process.exitCode = 1;
    return;
  }

  const db = getDb();

  const [identity] = await db
    .select()
    .from(phoneIdentities)
    .where(eq(phoneIdentities.phoneE164, phone))
    .limit(1);

  if (!identity) {
    console.error(
      `No account for ${phone}. They have to sign in once first — this script grants roles, it does not create people.`
    );
    process.exitCode = 1;
    return;
  }

  const [role] = await db.select().from(roles).where(eq(roles.key, roleKey)).limit(1);
  if (!role) {
    const available = await db.select({ key: roles.key }).from(roles);
    console.error(
      `No role "${roleKey}". Available: ${available.map((r) => r.key).join(', ')}`
    );
    process.exitCode = 1;
    return;
  }

  const [account] = await db.select().from(users).where(eq(users.id, identity.userId)).limit(1);
  if (account.status !== 'active') {
    console.error(`That account is ${account.status}. Reinstate it before granting a role.`);
    process.exitCode = 1;
    return;
  }

  if (revoke) {
    await db
      .delete(userRoles)
      .where(and(eq(userRoles.userId, identity.userId), eq(userRoles.roleId, role.id)));
  } else {
    await db
      .insert(userRoles)
      .values({ userId: identity.userId, roleId: role.id })
      .onConflictDoNothing();
  }

  // `actorUserId` is null: this was run from a shell, not by a signed-in
  // person, and the trail should say so rather than name someone.
  await recordAudit({
    action: revoke ? 'user.role_revoked' : 'user.role_granted',
    resourceType: 'user',
    resourceId: identity.userId,
    changes: { role: role.key, via: 'scripts/grant-role.ts' },
  });

  const current = await db
    .select({ key: roles.key })
    .from(userRoles)
    .innerJoin(roles, eq(roles.id, userRoles.roleId))
    .where(eq(userRoles.userId, identity.userId));

  console.log(`${revoke ? 'Revoked' : 'Granted'} ${role.key} for ${phone}.`);
  console.log(`Now holds: ${current.map((r) => r.key).join(', ') || 'no roles'}`);
  console.log('They must sign out and back in for a change to take effect in a live session.');
}

main()
  .then(() => closeDb())
  .catch(async (error) => {
    console.error(error);
    await closeDb();
    process.exitCode = 1;
  });
