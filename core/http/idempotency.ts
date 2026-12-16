import { createHash } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { getDb, type Tx } from '../db/client';
import { idempotencyRecords } from '../db/schema';
import { AppError } from '../errors/app-error';
import { log } from '../observability/context';

/**
 * Idempotent command execution.
 *
 * A customer on a bad connection taps "Place order" twice; a mobile browser
 * replays a POST on resume; a client-side retry fires because a response was
 * slow rather than lost. All three must produce exactly one order.
 *
 * The mechanism is the unique index on (scope, key):
 *
 *   1. INSERT ... ON CONFLICT DO NOTHING. Winning the insert means we hold the
 *      lease and may execute. Postgres arbitrates, so this is correct across
 *      processes and regions, not just within one Node instance.
 *   2. Losing means a concurrent or past attempt owns the key:
 *        - completed  -> replay the stored response verbatim
 *        - in_progress -> 409, tell the client to retry shortly; we must not
 *          run the command twice and must not invent a fake success
 *        - failed/expired lease -> take the lease over and retry
 *   3. The response is stored before the lease is marked complete, so a replay
 *      always has something to return.
 *
 * `requestFingerprint` catches a client reusing one key with a different body.
 * That is a client bug and returns 409 rather than silently handing back an
 * unrelated resource.
 *
 * This is deliberately separate from transaction retry (core/db/transaction):
 * that retries a rolled-back transaction with no side effects; this prevents a
 * *business operation* from running twice.
 */

const LEASE_TIMEOUT_MS = 60_000;
const RECORD_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * What may legally be stored as an idempotent response.
 *
 * The stored value goes to Postgres as JSONB and comes back parsed, so a
 * `Date` written here is a `string` on replay. The old signature was
 * `<T>` with an `as T` cast at every return site, which told the compiler
 * the round trip was lossless. It is not, and the lie cost a production
 * 500: checkout stored `reservationExpiresAt` as a Date, replayed it as a
 * string, and the route called `.toISOString()` on it.
 *
 * Constraining the generic makes that a compile error instead of a runtime
 * one, for every caller, not just the one that was found. If a value needs
 * a Date, serialise it before it crosses this boundary.
 */
export type JsonSafe =
  | string
  | number
  | boolean
  | null
  | undefined
  | JsonSafe[]
  | { [key: string]: JsonSafe };

export function fingerprint(payload: unknown): string {
  return createHash('sha256').update(JSON.stringify(payload ?? null)).digest('hex');
}

export type IdempotentOutcome<T> =
  | { status: 'executed'; value: T }
  | { status: 'replayed'; value: T };

export async function withIdempotency<T extends JsonSafe>(
  params: {
    scope: string;
    key: string;
    userId?: string;
    payload: unknown;
  },
  execute: () => Promise<{ value: T; resourceId?: string; responseStatus?: number }>
): Promise<IdempotentOutcome<T>> {
  const db = getDb();
  const fp = fingerprint(params.payload);
  const now = new Date();

  const inserted = await db
    .insert(idempotencyRecords)
    .values({
      scope: params.scope,
      key: params.key,
      userId: params.userId ?? null,
      requestFingerprint: fp,
      status: 'in_progress',
      lockedAt: now,
      expiresAt: new Date(now.getTime() + RECORD_TTL_MS),
    })
    .onConflictDoNothing({ target: [idempotencyRecords.scope, idempotencyRecords.key] })
    .returning({ id: idempotencyRecords.id });

  if (inserted.length === 0) {
    const [existing] = await db
      .select()
      .from(idempotencyRecords)
      .where(
        and(eq(idempotencyRecords.scope, params.scope), eq(idempotencyRecords.key, params.key))
      )
      .limit(1);

    if (!existing) throw AppError.internal('Idempotency record vanished mid-flight');

    if (existing.requestFingerprint !== fp) {
      throw new AppError(
        'IDEMPOTENCY_KEY_REUSED',
        'This idempotency key was already used with a different request body.'
      );
    }

    if (existing.status === 'completed') {
      log().info('idempotency.replayed', { scope: params.scope, key: params.key });
      return { status: 'replayed', value: existing.responseBody as T };
    }

    const leaseAge = now.getTime() - (existing.lockedAt?.getTime() ?? 0);
    if (existing.status === 'in_progress' && leaseAge < LEASE_TIMEOUT_MS) {
      throw new AppError(
        'CONFLICT',
        'An identical request is already being processed. Retry in a moment.',
        { details: { retryAfterMs: 2000 } }
      );
    }

    // Stale lease or previous failure: take it over.
    const reclaimed = await db
      .update(idempotencyRecords)
      .set({ status: 'in_progress', lockedAt: now })
      .where(
        and(
          eq(idempotencyRecords.id, existing.id),
          sql`${idempotencyRecords.status} <> 'completed'`
        )
      )
      .returning({ id: idempotencyRecords.id });

    if (reclaimed.length === 0) {
      const [again] = await db
        .select()
        .from(idempotencyRecords)
        .where(eq(idempotencyRecords.id, existing.id))
        .limit(1);
      if (again?.status === 'completed') {
        return { status: 'replayed', value: again.responseBody as T };
      }
      throw AppError.conflict('Could not acquire the idempotency lease.');
    }
  }

  try {
    const result = await execute();

    await db
      .update(idempotencyRecords)
      .set({
        status: 'completed',
        responseBody: result.value as never,
        responseStatus: result.responseStatus ?? 200,
        resourceId: result.resourceId ?? null,
        completedAt: new Date(),
      })
      .where(
        and(eq(idempotencyRecords.scope, params.scope), eq(idempotencyRecords.key, params.key))
      );

    return { status: 'executed', value: result.value };
  } catch (e) {
    // Mark failed so a legitimate retry can take the lease without waiting
    // out the full lease timeout.
    await db
      .update(idempotencyRecords)
      .set({ status: 'failed', lockedAt: null })
      .where(
        and(eq(idempotencyRecords.scope, params.scope), eq(idempotencyRecords.key, params.key))
      )
      .catch(() => undefined);
    throw e;
  }
}

/**
 * Housekeeping for the expiry job.
 *
 * Deletes in bounded batches. An unbounded DELETE on a large table holds locks
 * and bloats WAL for as long as it runs; a capped batch keeps each statement
 * short and lets the job make steady progress across ticks.
 */
export async function purgeExpiredIdempotencyRecords(limit = 500): Promise<number> {
  const db = getDb();
  const rows = await db
    .delete(idempotencyRecords)
    .where(
      sql`${idempotencyRecords.id} IN (
        SELECT id FROM ${idempotencyRecords}
         WHERE expires_at < now()
         LIMIT ${limit}
      )`
    )
    .returning({ id: idempotencyRecords.id });
  return rows.length;
}

/* ------------------------------------------------------------------ *
 *  Transactional variant
 * ------------------------------------------------------------------ */

/**
 * Idempotency recorded INSIDE the caller's transaction.
 *
 * `withIdempotency` above is lease-based: it inserts a lease, runs the
 * command, then marks the record complete — three separate transactions.
 * That is the right shape for a long command with external side effects (a
 * payment call), where the lease must outlive any single transaction.
 *
 * It has one gap that matters for a short, purely-database command: if the
 * command commits but the "completed" update does not land, the record stays
 * `in_progress`, and once the lease ages out a retry RE-EXECUTES. For an
 * order that is caught by other means; for a cart add it would silently
 * double a quantity.
 *
 * This variant closes that gap by writing the record and the business change
 * in ONE transaction. Either both commit or neither does.
 *
 * Concurrency is handled by Postgres, not by us: with `ON CONFLICT DO
 * NOTHING`, a second transaction inserting the same (scope, key) BLOCKS until
 * the first commits or aborts. If it committed, the second inserts nothing
 * and replays its stored response. If it aborted, the second inserts and
 * proceeds. No lease timeout, no polling, no double execution.
 *
 * Same table and same semantics as the lease version — deliberately not a
 * second idempotency system.
 */
export async function withTransactionalIdempotency<T extends JsonSafe>(
  params: { scope: string; key: string; userId?: string | null; payload: unknown },
  tx: Tx,
  execute: () => Promise<T>
): Promise<IdempotentOutcome<T>> {
  const fp = fingerprint(params.payload);
  const now = new Date();

  const inserted = await tx
    .insert(idempotencyRecords)
    .values({
      scope: params.scope,
      key: params.key,
      userId: params.userId ?? null,
      requestFingerprint: fp,
      status: 'in_progress',
      lockedAt: now,
      expiresAt: new Date(now.getTime() + RECORD_TTL_MS),
    })
    .onConflictDoNothing({ target: [idempotencyRecords.scope, idempotencyRecords.key] })
    .returning({ id: idempotencyRecords.id });

  if (inserted.length === 0) {
    // Reached only after any concurrent inserter has committed.
    const [existing] = await tx
      .select()
      .from(idempotencyRecords)
      .where(
        and(eq(idempotencyRecords.scope, params.scope), eq(idempotencyRecords.key, params.key))
      )
      .limit(1);

    if (!existing) throw AppError.internal('Idempotency record vanished mid-flight');

    if (existing.requestFingerprint !== fp) {
      throw new AppError(
        'IDEMPOTENCY_KEY_REUSED',
        'This idempotency key was already used with a different request.'
      );
    }

    if (existing.status === 'completed') {
      log().info('idempotency.replayed', { scope: params.scope });
      return { status: 'replayed', value: existing.responseBody as T };
    }

    // A record stuck at `in_progress` cannot exist here under this scheme —
    // the row and the work commit together — so it means a crashed process
    // left a lease-version record behind. Refuse rather than guess.
    throw AppError.conflict('An identical request is already being processed. Retry in a moment.');
  }

  const value = await execute();

  await tx
    .update(idempotencyRecords)
    .set({
      status: 'completed',
      responseBody: value as never,
      responseStatus: 200,
      completedAt: new Date(),
    })
    .where(
      and(eq(idempotencyRecords.scope, params.scope), eq(idempotencyRecords.key, params.key))
    );

  return { status: 'executed', value };
}
