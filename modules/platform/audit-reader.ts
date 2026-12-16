import { and, count, desc, eq, ilike, or, sql } from 'drizzle-orm';
import { getDb } from '@/core/db/client';
import { users } from '@/modules/identity/schema';
import { phoneIdentities } from '@/modules/identity/schema';
import { auditLogs } from './schema';

/**
 * Reading the audit trail.
 *
 * The writer lives in `audit-service.ts`; this is the other half. Kept
 * separate because they have opposite risk profiles — the writer runs inside
 * other people's transactions and must never fail loudly, while this is a
 * plain read behind `AUDIT_READ` that should fail loudly if it cannot answer.
 *
 * There is no update and no delete here, and there is not going to be. An
 * audit log that an administrator can edit answers "who did this" with
 * "whoever last had the chance to change this page".
 */

export type AuditFilters = {
  q?: string;
  action?: string;
  resourceType?: string;
  page?: number;
  limit?: number;
};

export type AuditRow = {
  id: string;
  action: string;
  resourceType: string;
  resourceId: string | null;
  changes: Record<string, unknown> | null;
  actorUserId: string | null;
  actorRole: string | null;
  /** Masked. See `maskPhone`. */
  actorPhone: string | null;
  ip: string | null;
  correlationId: string | null;
  createdAt: Date;
};

/**
 * `+919876543210` → `+9198*****210`.
 *
 * The trail has to identify the actor well enough for an administrator to
 * recognise them, which a masked number does. A full one turns a security
 * feature into a directory of staff mobile numbers for anyone who reaches
 * this page.
 */
function maskPhone(phone: string | null): string | null {
  if (!phone || phone.length < 8) return phone;
  return `${phone.slice(0, 5)}${'*'.repeat(phone.length - 8)}${phone.slice(-3)}`;
}

export async function listAuditLogs(filters: AuditFilters = {}) {
  const db = getDb();
  const limit = Math.min(Math.max(filters.limit ?? 50, 1), 100);
  const page = Math.max(filters.page ?? 1, 1);

  const conditions = [];
  if (filters.action) conditions.push(eq(auditLogs.action, filters.action));
  if (filters.resourceType) conditions.push(eq(auditLogs.resourceType, filters.resourceType));
  if (filters.q) {
    const term = `%${filters.q}%`;
    conditions.push(
      or(
        ilike(auditLogs.action, term),
        ilike(auditLogs.resourceType, term),
        ilike(auditLogs.correlationId, term)
      )!
    );
  }
  const where = conditions.length > 0 ? and(...conditions) : undefined;

  const [rows, [{ total }]] = await Promise.all([
    db
      .select({
        id: auditLogs.id,
        action: auditLogs.action,
        resourceType: auditLogs.resourceType,
        resourceId: auditLogs.resourceId,
        changes: auditLogs.changes,
        actorUserId: auditLogs.actorUserId,
        actorRole: auditLogs.actorRole,
        actorPhone: phoneIdentities.phoneE164,
        ip: auditLogs.ip,
        correlationId: auditLogs.correlationId,
        createdAt: auditLogs.createdAt,
      })
      .from(auditLogs)
      .leftJoin(users, eq(users.id, auditLogs.actorUserId))
      .leftJoin(
        phoneIdentities,
        and(eq(phoneIdentities.userId, users.id), eq(phoneIdentities.isPrimary, true))
      )
      .where(where)
      .orderBy(desc(auditLogs.createdAt))
      .limit(limit)
      .offset((page - 1) * limit),
    db.select({ total: count() }).from(auditLogs).where(where),
  ]);

  return {
    items: rows.map((r) => ({ ...r, actorPhone: maskPhone(r.actorPhone) })) as AuditRow[],
    total,
    page,
    pages: Math.max(Math.ceil(total / limit), 1),
  };
}

/**
 * The action and resource names actually present, for the filter dropdowns.
 *
 * Derived from the data rather than from a constant, because the writer
 * accepts any string and a hard-coded list would quietly stop offering
 * whatever was added last.
 */
export async function auditFacets() {
  const db = getDb();
  const [actions, resources] = await Promise.all([
    db
      .select({ value: auditLogs.action, n: count() })
      .from(auditLogs)
      .groupBy(auditLogs.action)
      .orderBy(desc(count()))
      .limit(40),
    db
      .select({ value: auditLogs.resourceType, n: count() })
      .from(auditLogs)
      .groupBy(auditLogs.resourceType)
      .orderBy(desc(count()))
      .limit(40),
  ]);
  return { actions, resources };
}

/** How far back the trail goes, which is the first thing to check before trusting it. */
export async function auditCoverage() {
  const db = getDb();
  const [row] = await db
    .select({
      total: count(),
      oldest: sql<Date | null>`min(${auditLogs.createdAt})`,
      newest: sql<Date | null>`max(${auditLogs.createdAt})`,
    })
    .from(auditLogs);
  return row;
}
