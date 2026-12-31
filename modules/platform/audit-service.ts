import type { Executor } from '@/core/db/client';
import { getDb } from '@/core/db/client';
import { auditLogs } from './schema';
import { getContext, log } from '@/core/observability/context';
import { highestRole } from '@/core/security/rbac';
import type { SessionPrincipal } from '@/core/security/session';

/**
 * Administrative audit trail.
 *
 * Every privileged catalogue mutation writes one row here. The write takes an
 * `Executor`, so callers inside a transaction pass `tx` and the audit entry
 * commits atomically with the change it describes — an audit log that can
 * disagree with the data it audits is worse than none.
 *
 * Failures are logged and swallowed. This is deliberate and narrow: auditing
 * is observability, and an unavailable audit table must not take down product
 * administration. It only applies to the non-transactional path; inside a
 * transaction the error propagates and rolls the change back with it.
 */

export type AuditEntry = {
  action: string;
  resourceType: string;
  resourceId?: string | null;
  /** Already-scrubbed before/after diff. Never put secrets in here. */
  changes?: Record<string, unknown> | null;
  actor?: SessionPrincipal | null;
  /**
   * The acting user when only an id is to hand.
   *
   * Service-layer callers often hold a verified user id rather than a whole
   * principal. Without this they could only record a null actor, which makes
   * an audit trail that cannot answer "who did this" — the one question it
   * exists for.
   */
  actorUserId?: string | null;
  ip?: string | null;
  userAgent?: string | null;
};

export async function recordAudit(entry: AuditEntry, exec?: Executor): Promise<void> {
  const row = {
    actorUserId: entry.actor?.userId ?? entry.actorUserId ?? null,
    /*
     * The most privileged role held, not whichever came first.
     *
     * `roles[0]` recorded "customer" for every staff member, because every
     * staff account also holds `customer` and that is the row the join
     * happened to return first. The trail then read as though a shopper had
     * changed the store's settings — the opposite of what an audit log is
     * for. Existing rows keep what they recorded: this table is append-only
     * and correcting history in it would be the worse fault.
     */
    actorRole: highestRole(entry.actor?.roles) ?? null,
    action: entry.action,
    resourceType: entry.resourceType,
    resourceId: entry.resourceId ?? null,
    changes: entry.changes ?? null,
    ip: entry.ip ?? null,
    userAgent: entry.userAgent ?? null,
    correlationId: getContext()?.correlationId ?? null,
  };

  if (exec) {
    await (exec as ReturnType<typeof getDb>).insert(auditLogs).values(row);
    return;
  }

  try {
    await getDb().insert(auditLogs).values(row);
  } catch (e) {
    log().error('audit.write_failed', { action: entry.action, error: e });
  }
}

/**
 * Builds a minimal before/after diff.
 *
 * Only changed keys are kept, so an audit row records the edit rather than a
 * copy of the whole entity — cheaper to store and far easier to read.
 */
export function diff<T extends Record<string, unknown>>(
  before: T,
  after: Partial<T>
): Record<string, { from: unknown; to: unknown }> {
  const out: Record<string, { from: unknown; to: unknown }> = {};
  for (const [key, next] of Object.entries(after)) {
    if (next === undefined) continue;
    const prev = before[key];
    const same =
      prev instanceof Date && next instanceof Date
        ? prev.getTime() === next.getTime()
        : prev === next;
    if (!same) out[key] = { from: prev ?? null, to: next ?? null };
  }
  return out;
}
