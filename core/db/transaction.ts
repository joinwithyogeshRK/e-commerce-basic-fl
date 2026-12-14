import { getDb, type Database, type Tx } from './client';
import { AppError } from '../errors/app-error';
import { log } from '../observability/context';

/**
 * Transaction helper with bounded, class-aware retries.
 *
 * Postgres aborts a transaction with a SQLSTATE in class 40 when it cannot
 * serialise it (40001) or detects a deadlock (40P01). Both are transient and
 * the whole transaction is rolled back, so re-running it is safe BY
 * DEFINITION — no partial effect survived. That is the only situation in which
 * this helper retries.
 *
 * It deliberately does NOT retry on:
 *   - constraint violations (23xxx) — a real business conflict
 *   - timeouts (57014) — retrying piles load onto an already-struggling db
 *   - anything else — an unknown error may have had side effects outside the
 *     transaction (an enqueued job, an outbound call), and blind retry would
 *     duplicate them.
 *
 * Retrying a transaction is NOT the same as retrying a business operation.
 * Duplicate-submission safety is the job of the idempotency layer, not this.
 */

const RETRYABLE_SQLSTATES = new Set([
  '40001', // serialization_failure
  '40P01', // deadlock_detected
]);

export type IsolationLevel = 'read committed' | 'repeatable read' | 'serializable';

export type TxOptions = {
  isolationLevel?: IsolationLevel;
  maxAttempts?: number;
  /** Label used in logs and metrics. */
  name?: string;
};

/**
 * Extracts the Postgres SQLSTATE from a thrown error.
 *
 * Drizzle wraps driver errors in a `DrizzleQueryError` and puts the original
 * pg error on `.cause`, so reading `e.code` alone finds nothing. That made
 * every classification below silently fail open: `isRetryableDbError` always
 * returned false, so serialization failures (40001) were never retried, and
 * `mapConstraintError` never matched a constraint. The cause chain is walked
 * here, once, so no caller has to know how the driver wraps things.
 */
export function sqlState(e: unknown): string | undefined {
  let current: unknown = e;
  for (let depth = 0; current && typeof current === 'object' && depth < 5; depth++) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)) return code;
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

/** The constraint a violation names, following the same cause chain. */
export function violatedConstraint(e: unknown): string | undefined {
  let current: unknown = e;
  for (let depth = 0; current && typeof current === 'object' && depth < 5; depth++) {
    const constraint = (current as { constraint?: unknown }).constraint;
    if (typeof constraint === 'string') return constraint;
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

export function isRetryableDbError(e: unknown): boolean {
  const code = sqlState(e);
  return code !== undefined && RETRYABLE_SQLSTATES.has(code);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Exponential backoff with full jitter — avoids retry convoys. */
function backoffMs(attempt: number): number {
  const base = Math.min(20 * 2 ** (attempt - 1), 250);
  return Math.floor(Math.random() * base);
}

export async function withTransaction<T>(
  fn: (tx: Tx) => Promise<T>,
  options: TxOptions = {},
  database?: Database
): Promise<T> {
  const db = database ?? getDb();
  const maxAttempts = options.maxAttempts ?? 3;
  const name = options.name ?? 'tx';

  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      // `as never` bridges the two driver-specific transaction signatures,
      // which are structurally identical but nominally distinct.
      return await (db as Database).transaction(
        (tx) => fn(tx as Tx),
        options.isolationLevel ? { isolationLevel: options.isolationLevel } : undefined
      ) as T;
    } catch (e) {
      lastError = e;

      if (!isRetryableDbError(e) || attempt === maxAttempts) break;

      const wait = backoffMs(attempt);
      log().warn('db.transaction_retry', {
        name,
        attempt,
        maxAttempts,
        sqlState: sqlState(e),
        backoffMs: wait,
      });
      await sleep(wait);
    }
  }

  if (isRetryableDbError(lastError)) {
    throw new AppError('CONFLICT', 'The request conflicted with another operation. Please retry.', {
      cause: lastError,
      details: { sqlState: sqlState(lastError), attempts: maxAttempts },
    });
  }
  throw lastError;
}

/** Maps Postgres constraint violations onto domain errors at the data edge. */
export function mapConstraintError(e: unknown, map: Record<string, AppError>): never {
  const code = sqlState(e);
  if (code === '23505' || code === '23514' || code === '23503') {
    const constraint = violatedConstraint(e) ?? '';
    const mapped = map[constraint];
    if (mapped) throw mapped;
  }
  throw e;
}
