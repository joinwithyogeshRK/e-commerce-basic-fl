/**
 * RBAC drift inspector and reconciler.
 *
 *   npm run rbac:sync            report drift, change nothing
 *   npm run rbac:sync -- --check report drift and exit non-zero if any (CI)
 *   npm run rbac:sync -- --apply add missing grants, revoke obsolete ones
 *
 * Reporting is the default because applying changes administrator privileges.
 * `--apply` touches only roles that `ROLE_PERMISSIONS` defines; a role the
 * code no longer knows about is reported and left exactly as it is.
 */
import '@/core/config/load-env';
import { closeDb } from '@/core/db/client';
import {
  diffRolePermissions,
  isClean,
  obsoleteRoles,
  reconcileRolePermissions,
  usersHoldingRole,
} from '@/core/security/rbac-sync';

function list(title: string, rows: string[]) {
  if (rows.length === 0) return;
  console.log(`\n  ${title} (${rows.length})`);
  for (const row of rows) console.log(`    - ${row}`);
}

async function main() {
  const apply = process.argv.includes('--apply');
  const check = process.argv.includes('--check');

  // A verify run on a machine with no database configured should not fail;
  // the gate is for environments that actually have one.
  if (!process.env.DATABASE_URL && !process.env.DATABASE_URL_UNPOOLED) {
    console.log('[rbac] no DATABASE_URL configured — skipping');
    return;
  }

  const drift = await diffRolePermissions();

  console.log(apply ? '[rbac] reconciling' : '[rbac] reporting only (pass --apply to change)');

  list(
    'MISSING grants — defined in code, absent from the database',
    drift.missing.map((g) => `${g.role} -> ${g.permission}`)
  );
  list(
    'OBSOLETE grants — in the database, no longer defined in code',
    drift.obsolete.map((g) => `${g.role} -> ${g.permission}`)
  );
  list('Roles missing from the database', drift.missingRoles);
  list('Permissions missing from the database', drift.missingPermissions);

  if (drift.unknownRoles.length > 0) {
    console.log(`\n  UNKNOWN roles — present in the database, not defined in code`);
    for (const key of drift.unknownRoles) {
      const holders = await usersHoldingRole(key);
      console.log(
        `    - ${key}  (${holders} user${holders === 1 ? '' : 's'} assigned)` +
          (holders === 0 ? '  [safe to remove]' : '  [IN USE — do not remove]')
      );
    }
    console.log('    Reconciliation never modifies these. Remove them with a migration.');
  }

  if (isClean(drift)) {
    console.log('\n[rbac] code and database agree — no drift');
  }

  if (apply) {
    const result = await reconcileRolePermissions({ apply: true });
    console.log(
      `\n[rbac] applied: +${result.rolesCreated} roles, +${result.permissionsCreated} permissions, ` +
        `+${result.grantsAdded} grants, -${result.grantsRevoked} grants`
    );

    const after = await diffRolePermissions();
    if (!isClean(after)) {
      throw new Error('[rbac] drift remains after reconciliation: ' + JSON.stringify(after));
    }
    console.log('[rbac] verified clean after reconciliation');
  }

  const stale = await obsoleteRoles();
  if (stale.length > 0 && !apply) {
    console.log(`\n[rbac] note: ${stale.length} obsolete role row(s): ${stale.join(', ')}`);
  }

  if (check && !isClean(drift)) {
    throw new Error(
      'RBAC drift detected. Run `npm run rbac:sync -- --apply` to reconcile.'
    );
  }
}

main()
  .then(() => closeDb())
  .then(() => process.exit(0))
  .catch(async (e) => {
    console.error('[rbac] failed:', e instanceof Error ? e.message : e);
    await closeDb().catch(() => {});
    process.exit(1);
  });
