import { and, eq, isNotNull, lt, sql } from 'drizzle-orm';
import { getDb, type Executor } from '../db/client';
import { backgroundJobs } from '../db/schema';
import { getContext, log } from '../observability/context';
import { jobPayloads, type JobPayload, type JobType } from './types';
import { AppError } from '../errors/app-error';

/**
 * Postgres-backed job queue.
 *
 * Claiming uses `FOR UPDATE SKIP LOCKED`, which is the standard competing-
 * consumer pattern: concurrent workers each take a disjoint batch without
 * blocking one another and without a row ever being handed to two workers.
 *
 * Jobs must be written to be idempotent, because at-least-once delivery is the
 * only guarantee available — a worker can die after doing the work but before
 * marking the row complete.
 *
 * ── One clock ──────────────────────────────────────────────────────────────
 * `run_at` is compared against the database's `now()` when claiming, so a job
 * with no explicit delay is stamped by the database too, not by the Node
 * process that enqueued it. Those are different clocks: the application runs
 * on serverless instances and the database is elsewhere, and a few
 * milliseconds of ordinary skew is enough for a just-enqueued job to be in
 * its own future and get skipped. It would be picked up on the next poll, so
 * the symptom is a job that is simply late for no reason — which is exactly
 * the kind of thing nobody ever manages to reproduce.
 */

export type EnqueueOptions = {
  runAt?: Date;
  priority?: number;
  maxAttempts?: number;
  queue?: string;
  /** Dedupe key: a second enqueue while one is queued/running is a no-op. */
  uniqueKey?: string;
};

export async function enqueue<T extends JobType>(
  type: T,
  payload: JobPayload<T>,
  options: EnqueueOptions = {},
  exec: Executor = getDb()
): Promise<string | null> {
  const schema = jobPayloads[type];
  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    throw AppError.validation(`Invalid payload for job ${type}`, parsed.error.issues);
  }

  const db = exec as ReturnType<typeof getDb>;
  const rows = await db
    .insert(backgroundJobs)
    .values({
      type,
      queue: options.queue ?? 'default',
      payload: parsed.data as Record<string, unknown>,
      // The database stamps it, not this process — see "One clock" above. An
      // explicit delay is still the caller's own Date, because a caller
      // asking for "in ten minutes" has already chosen its reference.
      runAt: options.runAt ?? sql`now()`,
      priority: options.priority ?? 0,
      maxAttempts: options.maxAttempts ?? 5,
      uniqueKey: options.uniqueKey ?? null,
      correlationId: getContext()?.correlationId ?? null,
    })
    .onConflictDoNothing()
    .returning({ id: backgroundJobs.id });

  return rows[0]?.id ?? null;
}

export type ClaimedJob = {
  id: string;
  type: string;
  payload: Record<string, unknown>;
  attempts: number;
  maxAttempts: number;
  correlationId: string | null;
};

export async function claimJobs(
  workerId: string,
  limit = 10,
  queue = 'default'
): Promise<ClaimedJob[]> {
  const db = getDb();

  // Single statement: the CTE selects-and-locks, the UPDATE marks them running.
  const result = await db.execute<ClaimedJob>(sql`
    WITH claimed AS (
      SELECT id
        FROM ${backgroundJobs}
       WHERE status = 'queued'
         AND queue = ${queue}
         AND run_at <= now()
       ORDER BY priority DESC, run_at ASC
       LIMIT ${limit}
       FOR UPDATE SKIP LOCKED
    )
    UPDATE ${backgroundJobs} AS j
       SET status = 'running',
           locked_at = now(),
           locked_by = ${workerId},
           attempts = j.attempts + 1,
           updated_at = now()
      FROM claimed
     WHERE j.id = claimed.id
    RETURNING j.id, j.type, j.payload, j.attempts, j.max_attempts AS "maxAttempts",
              j.correlation_id AS "correlationId";
  `);

  return (result as unknown as { rows?: ClaimedJob[] }).rows ?? (result as unknown as ClaimedJob[]);
}

export async function completeJob(jobId: string, summary?: Record<string, unknown>) {
  const db = getDb();
  await db
    .update(backgroundJobs)
    .set({
      status: 'succeeded',
      completedAt: new Date(),
      lockedAt: null,
      lockedBy: null,
      lastError: summary ? JSON.stringify(summary).slice(0, 2000) : null,
    })
    .where(eq(backgroundJobs.id, jobId));
}

/**
 * Failure handling: exponential backoff with jitter until `maxAttempts`, then
 * the row is dead-lettered. Dead-lettered jobs are never retried automatically
 * — they are a signal that something needs a human, and silently retrying
 * forever would hide it.
 */
export async function failJob(job: ClaimedJob, error: unknown) {
  const db = getDb();
  const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  const exhausted = job.attempts >= job.maxAttempts;

  if (exhausted) {
    await db
      .update(backgroundJobs)
      .set({
        status: 'dead_letter',
        deadLetteredAt: new Date(),
        lastError: message.slice(0, 4000),
        lockedAt: null,
        lockedBy: null,
      })
      .where(eq(backgroundJobs.id, job.id));

    log().error('job.dead_lettered', { jobId: job.id, type: job.type, attempts: job.attempts, error: message });
    return;
  }

  const backoffMs = Math.min(2 ** job.attempts * 1000, 15 * 60_000);
  const jitter = Math.floor(Math.random() * backoffMs * 0.3);

  await db
    .update(backgroundJobs)
    .set({
      status: 'queued',
      runAt: new Date(Date.now() + backoffMs + jitter),
      lastError: message.slice(0, 4000),
      lockedAt: null,
      lockedBy: null,
    })
    .where(eq(backgroundJobs.id, job.id));

  log().warn('job.retry_scheduled', {
    jobId: job.id,
    type: job.type,
    attempt: job.attempts,
    retryInMs: backoffMs + jitter,
  });
}

/** Recovers jobs whose worker died mid-flight and never released the lock. */
export async function reapStuckJobs(olderThanMs = 10 * 60_000): Promise<number> {
  const db = getDb();
  const rows = await db
    .update(backgroundJobs)
    .set({ status: 'queued', lockedAt: null, lockedBy: null })
    .where(
      and(
        eq(backgroundJobs.status, 'running'),
        isNotNull(backgroundJobs.lockedAt),
        lt(backgroundJobs.lockedAt, new Date(Date.now() - olderThanMs))
      )
    )
    .returning({ id: backgroundJobs.id });

  if (rows.length) log().warn('job.reaped_stuck', { count: rows.length });
  return rows.length;
}
