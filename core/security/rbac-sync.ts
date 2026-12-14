import { and, eq } from 'drizzle-orm';
import { getDb, type Executor } from '../db/client';
import { withTransaction } from '../db/transaction';
import { log } from '../observability/context';
import { env } from '../config/env';
import { permissions, rolePermissions, roles, userRoles } from '@/modules/identity/schema';
import { PERMISSIONS, ROLE_PERMISSIONS, ROLES } from './rbac';

/**
 * Keeps code-defined roles and database grants honest about each other.
 *
 * `resolveSession` reads a principal's permissions from `role_permissions`,
 * NOT from the `ROLE_PERMISSIONS` map in `rbac.ts`. The map is the intent;
 * the table is the authority. Nothing previously compared them, so drift was
 * invisible in both directions:
 *
 *   - a permission added in code but never seeded quietly disabled an
 *     administrator capability, and the symptom was a 403 nobody could explain;
 *   - a grant left behind after code dropped it quietly kept working.
 *
 * The seed only ever added rows (`onConflictDoNothing`), so it could not
 * correct the second case at all.
 *
 * Reconciliation is deliberately NOT automatic. Granting administrator
 * permissions as a side effect of a process starting is exactly the kind of
 * silent privilege change this module exists to make visible.
 */

export type GrantRef = { role: string; permission: string };

export type RbacDrift = {
  /** Defined in code, absent from the database. Capabilities silently lost. */
  missing: GrantRef[];
  /** Present in the database, no longer defined in code. Privilege retained. */
  obsolete: GrantRef[];
  /** Roles in code with no row in `roles`. */
  missingRoles: string[];
  /** Permissions in code with no row in `permissions`. */
  missingPermissions: string[];
  /**
   * Roles in the database that code no longer defines. Reported, never
   * touched: reconciliation only reasons about roles it has intent for, so a
   * role belonging to another concern cannot be stripped by accident.
   */
  unknownRoles: string[];
};

export const isClean = (drift: RbacDrift): boolean =>
  drift.missing.length === 0 &&
  drift.obsolete.length === 0 &&
  drift.missingRoles.length === 0 &&
  drift.missingPermissions.length === 0;

function intendedGrants(): Set<string> {
  const out = new Set<string>();
  for (const [role, perms] of Object.entries(ROLE_PERMISSIONS)) {
    for (const permission of perms) out.add(`${role} ${permission}`);
  }
  return out;
}

/** Reads the database and reports every difference. Never writes. */
export async function diffRolePermissions(exec: Executor = getDb()): Promise<RbacDrift> {
  const db = exec as ReturnType<typeof getDb>;

  // Sequential, not Promise.all: this also runs inside a transaction, and a
  // pg client cannot execute concurrent queries on one connection. Three
  // small reads gain nothing from parallelism anyway.
  const roleRows = await db.select({ id: roles.id, key: roles.key }).from(roles);
  const permRows = await db.select({ id: permissions.id, key: permissions.key }).from(permissions);
  const grantRows = await db
    .select({ roleKey: roles.key, permissionKey: permissions.key })
    .from(rolePermissions)
    .innerJoin(roles, eq(roles.id, rolePermissions.roleId))
    .innerJoin(permissions, eq(permissions.id, rolePermissions.permissionId));

  const codeRoles = new Set<string>(Object.values(ROLES));
  const codePermissions = new Set<string>(Object.values(PERMISSIONS));
  const dbRoleKeys = new Set(roleRows.map((r) => r.key));
  const dbPermKeys = new Set(permRows.map((p) => p.key));

  const intended = intendedGrants();
  const actual = new Set(grantRows.map((g) => `${g.roleKey} ${g.permissionKey}`));

  const missing: GrantRef[] = [];
  for (const entry of intended) {
    if (!actual.has(entry)) {
      const [role, permission] = entry.split(' ');
      missing.push({ role, permission });
    }
  }

  const obsolete: GrantRef[] = [];
  for (const entry of actual) {
    const [role, permission] = entry.split(' ');
    // Only roles code has an opinion about are candidates for revocation.
    if (!codeRoles.has(role)) continue;
    if (!intended.has(entry)) obsolete.push({ role, permission });
  }

  return {
    missing,
    obsolete,
    missingRoles: [...codeRoles].filter((r) => !dbRoleKeys.has(r)),
    missingPermissions: [...codePermissions].filter((p) => !dbPermKeys.has(p)),
    unknownRoles: [...dbRoleKeys].filter((r) => !codeRoles.has(r)),
  };
}

export type ReconcileResult = {
  drift: RbacDrift;
  applied: boolean;
  rolesCreated: number;
  permissionsCreated: number;
  grantsAdded: number;
  grantsRevoked: number;
};

/**
 * Brings the database in line with the code definition.
 *
 * `apply` defaults to false, so calling this reports rather than changes
 * privileges. One transaction, so a half-reconciled permission table is never
 * observable. Roles absent from `ROLE_PERMISSIONS` are never modified.
 */
export async function reconcileRolePermissions(
  options: { apply?: boolean } = {}
): Promise<ReconcileResult> {
  const apply = options.apply ?? false;
  const drift = await diffRolePermissions();

  if (!apply) {
    return {
      drift,
      applied: false,
      rolesCreated: 0,
      permissionsCreated: 0,
      grantsAdded: 0,
      grantsRevoked: 0,
    };
  }

  return withTransaction(
    async (tx) => {
      let rolesCreated = 0;
      let permissionsCreated = 0;

      if (drift.missingRoles.length > 0) {
        await tx
          .insert(roles)
          .values(
            drift.missingRoles.map((key) => ({
              key,
              name: key.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
              isSystem: true,
            }))
          )
          .onConflictDoNothing({ target: roles.key });
        rolesCreated = drift.missingRoles.length;
      }

      if (drift.missingPermissions.length > 0) {
        await tx
          .insert(permissions)
          .values(drift.missingPermissions.map((key) => ({ key, description: key })))
          .onConflictDoNothing({ target: permissions.key });
        permissionsCreated = drift.missingPermissions.length;
      }

      const roleRows = await tx.select({ id: roles.id, key: roles.key }).from(roles);
      const permRows = await tx
        .select({ id: permissions.id, key: permissions.key })
        .from(permissions);
      const roleId = new Map(roleRows.map((r) => [r.key, r.id]));
      const permId = new Map(permRows.map((p) => [p.key, p.id]));

      // Recomputed against the rows that now exist, so grants whose role or
      // permission was only just created are included in this same pass.
      const fresh = await diffRolePermissions(tx);

      let grantsAdded = 0;
      if (fresh.missing.length > 0) {
        const values = fresh.missing
          .map((g) => ({ roleId: roleId.get(g.role), permissionId: permId.get(g.permission) }))
          .filter(
            (v): v is { roleId: string; permissionId: string } => !!v.roleId && !!v.permissionId
          );
        if (values.length > 0) {
          await tx.insert(rolePermissions).values(values).onConflictDoNothing();
          grantsAdded = values.length;
        }
      }

      let grantsRevoked = 0;
      for (const g of fresh.obsolete) {
        const rid = roleId.get(g.role);
        const pid = permId.get(g.permission);
        if (!rid || !pid) continue;
        await tx
          .delete(rolePermissions)
          .where(and(eq(rolePermissions.roleId, rid), eq(rolePermissions.permissionId, pid)));
        grantsRevoked += 1;
      }

      log().info('rbac.reconciled', {
        rolesCreated,
        permissionsCreated,
        grantsAdded,
        grantsRevoked,
        unknownRoles: fresh.unknownRoles,
      });

      return {
        drift,
        applied: true,
        rolesCreated,
        permissionsCreated,
        grantsAdded,
        grantsRevoked,
      };
    },
    { name: 'rbac.reconcile' }
  );
}

/**
 * Validation hook for non-production environments.
 *
 * Throws on drift outside production, so a developer or a CI run finds it
 * immediately. In production it logs at error level instead of refusing to
 * boot: an unexpected grant is a problem to investigate, but taking the
 * storefront down over it turns a privilege question into an outage. It never
 * repairs anything — repair is the explicit `npm run rbac:sync -- --apply`.
 */
export async function assertRbacIntegrity(): Promise<RbacDrift> {
  const drift = await diffRolePermissions();
  if (isClean(drift)) return drift;

  const summary = {
    missing: drift.missing.length,
    obsolete: drift.obsolete.length,
    missingRoles: drift.missingRoles,
    missingPermissions: drift.missingPermissions.length,
    unknownRoles: drift.unknownRoles,
  };

  if (env.APP_ENV === 'production') {
    log().error('rbac.drift_detected', summary);
    return drift;
  }

  throw new Error(
    'RBAC drift between code and database: ' +
      JSON.stringify(summary) +
      '. Run `npm run rbac:sync` to inspect, `npm run rbac:sync -- --apply` to reconcile.'
  );
}

/**
 * Runs the integrity check at most once per server process.
 *
 * This is the "startup assertion" in practice. It is NOT wired into
 * `instrumentation.ts`: Next compiles that file for the Edge runtime as well,
 * and tracing `pg` through it fails to resolve `fs`, which poisons the module
 * graph and makes every page return 500. (Observed, not theorised.) Calling
 * it from the admin layout — a Node-runtime Server Component — gets the check
 * into the one place where RBAC actually decides something, costs one query
 * per process, and cannot break the storefront.
 *
 * The hard gate is `npm run rbac:check`, which exits non-zero in CI.
 */
let integrityCheck: Promise<void> | null = null;

export function verifyRbacIntegrityOnce(): void {
  if (integrityCheck) return;
  integrityCheck = assertRbacIntegrity()
    .then(() => {
      log().info('rbac.integrity_verified');
    })
    .catch((e: unknown) => {
      // Never throws onward: a drifted permission table is a loud operational
      // problem, not a reason to deny an administrator the page that would
      // let them fix it.
      log().error('rbac.integrity_failed', {
        error: e instanceof Error ? e.message : String(e),
      });
    });
}

/** Users currently holding a given role — the pre-check before removing one. */
export async function usersHoldingRole(
  roleKey: string,
  exec: Executor = getDb()
): Promise<number> {
  const db = exec as ReturnType<typeof getDb>;
  const rows = await db
    .select({ userId: userRoles.userId })
    .from(userRoles)
    .innerJoin(roles, eq(roles.id, userRoles.roleId))
    .where(eq(roles.key, roleKey));
  return rows.length;
}

/** Roles present in the database that code no longer defines. */
export async function obsoleteRoles(exec: Executor = getDb()): Promise<string[]> {
  const db = exec as ReturnType<typeof getDb>;
  const rows = await db.select({ key: roles.key }).from(roles);
  const codeRoles = new Set<string>(Object.values(ROLES));
  return rows.map((r) => r.key).filter((k) => !codeRoles.has(k));
}
