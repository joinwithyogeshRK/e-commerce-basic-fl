import { and, count, desc, eq, ilike, inArray, or, sql } from 'drizzle-orm';
import { getDb, type Executor } from '@/core/db/client';
import { AppError } from '@/core/errors/app-error';
import { withTransaction } from '@/core/db/transaction';
import { log } from '@/core/observability/context';
import { recordAudit } from '@/modules/platform/audit-service';
import { ROLES } from '@/core/security/rbac';
import { orders } from '@/modules/orders/schema';
import {
  phoneIdentities,
  roles,
  sessions,
  userProfiles,
  userRoles,
  users,
} from './schema';

/**
 * Customer and staff administration.
 *
 * Two rules shape everything here.
 *
 * First, a phone number is an authentication identity, so the list shows it
 * masked. An administrator needs to tell two customers apart, which a masked
 * number does; nobody needs this page to be an exportable directory of every
 * customer's mobile number.
 *
 * Second, role changes are the most dangerous writes in the application —
 * granting `super_admin` grants everything, including the ability to grant it
 * again. So they are transactional, audited, and refuse the two moves that
 * turn a mistake into an unrecoverable one: granting yourself a role, and
 * removing the last super admin.
 */

export type UserFilters = {
  q?: string;
  status?: string;
  role?: string;
  page?: number;
  limit?: number;
};

/** `+919876543210` → `+9198*****210`. */
function maskPhone(phone: string | null): string | null {
  if (!phone || phone.length < 8) return phone;
  return `${phone.slice(0, 5)}${'*'.repeat(phone.length - 8)}${phone.slice(-3)}`;
}

export async function listUsers(filters: UserFilters = {}) {
  const db = getDb();
  const limit = Math.min(Math.max(filters.limit ?? 25, 1), 100);
  const page = Math.max(filters.page ?? 1, 1);

  const conditions = [];
  if (filters.status) {
    conditions.push(
      eq(users.status, filters.status as (typeof users.status)['_']['data'])
    );
  }
  if (filters.q) {
    const term = `%${filters.q.trim()}%`;
    conditions.push(
      or(
        ilike(users.email, term),
        ilike(phoneIdentities.phoneE164, term),
        ilike(userProfiles.firstName, term),
        ilike(userProfiles.lastName, term)
      )!
    );
  }
  if (filters.role) {
    // A correlated exists() rather than a join, so filtering by one role does
    // not multiply the row out across a user's other roles.
    conditions.push(
      sql`exists (
        select 1 from ${userRoles}
        join ${roles} on ${roles.id} = ${userRoles.roleId}
        where ${userRoles.userId} = ${users.id} and ${roles.key} = ${filters.role}
      )`
    );
  }
  const where = conditions.length > 0 ? and(...conditions) : undefined;

  const base = db
    .select({
      id: users.id,
      email: users.email,
      status: users.status,
      lastLoginAt: users.lastLoginAt,
      createdAt: users.createdAt,
      phone: phoneIdentities.phoneE164,
      phoneVerifiedAt: phoneIdentities.verifiedAt,
      firstName: userProfiles.firstName,
      lastName: userProfiles.lastName,
    })
    .from(users)
    .leftJoin(
      phoneIdentities,
      and(eq(phoneIdentities.userId, users.id), eq(phoneIdentities.isPrimary, true))
    )
    .leftJoin(userProfiles, eq(userProfiles.userId, users.id));

  const [rows, [{ total }]] = await Promise.all([
    base.where(where).orderBy(desc(users.createdAt)).limit(limit).offset((page - 1) * limit),
    db
      .select({ total: count() })
      .from(users)
      .leftJoin(
        phoneIdentities,
        and(eq(phoneIdentities.userId, users.id), eq(phoneIdentities.isPrimary, true))
      )
      .leftJoin(userProfiles, eq(userProfiles.userId, users.id))
      .where(where),
  ]);

  const ids = rows.map((r) => r.id);

  // Roles and order counts in two batched queries rather than one pair per
  // row. A 25-row page should cost four queries, not fifty-four.
  const [granted, orderCounts] = await Promise.all([
    ids.length > 0
      ? db
          .select({ userId: userRoles.userId, key: roles.key, name: roles.name })
          .from(userRoles)
          .innerJoin(roles, eq(roles.id, userRoles.roleId))
          .where(inArray(userRoles.userId, ids))
      : Promise.resolve([] as { userId: string; key: string; name: string }[]),
    ids.length > 0
      ? db
          .select({ userId: orders.userId, n: count() })
          .from(orders)
          .where(inArray(orders.userId, ids))
          .groupBy(orders.userId)
      : Promise.resolve([] as { userId: string | null; n: number }[]),
  ]);

  const rolesByUser = new Map<string, string[]>();
  for (const g of granted) {
    rolesByUser.set(g.userId, [...(rolesByUser.get(g.userId) ?? []), g.key]);
  }
  const ordersByUser = new Map(orderCounts.map((o) => [o.userId, o.n]));

  return {
    items: rows.map((r) => ({
      id: r.id,
      name: [r.firstName, r.lastName].filter(Boolean).join(' ') || null,
      email: r.email,
      phone: maskPhone(r.phone),
      phoneVerified: r.phoneVerifiedAt !== null,
      status: r.status,
      roles: rolesByUser.get(r.id) ?? [],
      orderCount: ordersByUser.get(r.id) ?? 0,
      lastLoginAt: r.lastLoginAt,
      createdAt: r.createdAt,
    })),
    total,
    page,
    pages: Math.max(Math.ceil(total / limit), 1),
  };
}

/** Every role that can be granted, for the picker. */
export async function listRoles() {
  return getDb()
    .select({
      id: roles.id,
      key: roles.key,
      name: roles.name,
      description: roles.description,
      isSystem: roles.isSystem,
    })
    .from(roles)
    .orderBy(roles.name);
}

/* ------------------------------------------------------------------ *
 *  Writes
 * ------------------------------------------------------------------ */

async function superAdminCount(exec: Executor) {
  const db = exec as ReturnType<typeof getDb>;
  const [row] = await db
    .select({ n: count() })
    .from(userRoles)
    .innerJoin(roles, eq(roles.id, userRoles.roleId))
    .where(eq(roles.key, ROLES.SUPER_ADMIN));
  return row.n;
}

/**
 * Grants or revokes one role.
 *
 * Refuses two things outright. An actor cannot change their own roles — the
 * ordinary way privilege escalation happens is someone adding a permission to
 * the account they are already using, and "ask a second administrator" is a
 * cheap price for closing that. And the last super admin cannot be stripped,
 * because the resulting store has no one who can grant the role back.
 */
export async function setUserRole(params: {
  actorUserId: string;
  userId: string;
  roleKey: string;
  grant: boolean;
}): Promise<{ userId: string; roles: string[] }> {
  if (params.actorUserId === params.userId) {
    throw AppError.forbidden(
      'You cannot change your own roles. Another administrator has to do it.'
    );
  }

  return withTransaction(async (tx) => {
    const [target] = await tx.select().from(users).where(eq(users.id, params.userId)).limit(1);
    if (!target) throw AppError.notFound('User');

    const [role] = await tx.select().from(roles).where(eq(roles.key, params.roleKey)).limit(1);
    if (!role) throw AppError.notFound('Role');

    const [existing] = await tx
      .select()
      .from(userRoles)
      .where(and(eq(userRoles.userId, params.userId), eq(userRoles.roleId, role.id)))
      .limit(1);

    if (params.grant && existing) {
      // Already true. Say so rather than writing a duplicate audit entry.
      const current = await currentRoleKeys(tx, params.userId);
      return { userId: params.userId, roles: current };
    }

    if (!params.grant) {
      if (!existing) {
        const current = await currentRoleKeys(tx, params.userId);
        return { userId: params.userId, roles: current };
      }
      if (role.key === ROLES.SUPER_ADMIN && (await superAdminCount(tx)) <= 1) {
        throw AppError.conflict(
          'This is the only super admin. Grant the role to someone else before removing it here.'
        );
      }
      await tx
        .delete(userRoles)
        .where(and(eq(userRoles.userId, params.userId), eq(userRoles.roleId, role.id)));
    } else {
      await tx
        .insert(userRoles)
        .values({ userId: params.userId, roleId: role.id, grantedBy: params.actorUserId });
    }

    // Inside the transaction, so the trail cannot disagree with the grant.
    await recordAudit(
      {
        action: params.grant ? 'user.role_granted' : 'user.role_revoked',
        resourceType: 'user',
        resourceId: params.userId,
        changes: { role: role.key },
        actorUserId: params.actorUserId,
      },
      tx
    );

    const current = await currentRoleKeys(tx, params.userId);
    log().info('admin.user_role_changed', {
      userId: params.userId,
      role: role.key,
      grant: params.grant,
    });
    return { userId: params.userId, roles: current };
  });
}

async function currentRoleKeys(exec: Executor, userId: string): Promise<string[]> {
  const db = exec as ReturnType<typeof getDb>;
  const rows = await db
    .select({ key: roles.key })
    .from(userRoles)
    .innerJoin(roles, eq(roles.id, userRoles.roleId))
    .where(eq(userRoles.userId, userId));
  return rows.map((r) => r.key);
}

/**
 * Suspends or reinstates an account.
 *
 * Suspension revokes live sessions in the same transaction. Flipping a status
 * column while leaving the suspended person's cookie working is the kind of
 * half-measure that reads as a security control and isn't one — it is also
 * precisely why sessions here are server-side rather than JWTs.
 */
export async function setUserStatus(params: {
  actorUserId: string;
  userId: string;
  status: 'active' | 'suspended';
  reason?: string;
}): Promise<{ userId: string; status: string; sessionsRevoked: number }> {
  if (params.actorUserId === params.userId) {
    throw AppError.forbidden('You cannot suspend your own account.');
  }

  return withTransaction(async (tx) => {
    const [target] = await tx.select().from(users).where(eq(users.id, params.userId)).limit(1);
    if (!target) throw AppError.notFound('User');

    if (params.status === 'suspended' && (await currentRoleKeys(tx, params.userId)).includes(ROLES.SUPER_ADMIN)) {
      if ((await superAdminCount(tx)) <= 1) {
        throw AppError.conflict('This is the only super admin and cannot be suspended.');
      }
    }

    await tx
      .update(users)
      .set({ status: params.status, updatedAt: new Date() })
      .where(eq(users.id, params.userId));

    let sessionsRevoked = 0;
    if (params.status === 'suspended') {
      const revoked = await tx
        .delete(sessions)
        .where(eq(sessions.userId, params.userId))
        .returning({ id: sessions.id });
      sessionsRevoked = revoked.length;
    }

    await recordAudit(
      {
        action: params.status === 'suspended' ? 'user.suspended' : 'user.reinstated',
        resourceType: 'user',
        resourceId: params.userId,
        changes: {
          from: target.status,
          to: params.status,
          reason: params.reason ?? null,
          sessionsRevoked,
        },
        actorUserId: params.actorUserId,
      },
      tx
    );

    log().warn('admin.user_status_changed', {
      userId: params.userId,
      status: params.status,
      sessionsRevoked,
    });

    return { userId: params.userId, status: params.status, sessionsRevoked };
  });
}
