import { logger } from '../observability/logger';

/**
 * Bounded retry on connection acquisition.
 *
 * Neon suspends a free-tier compute when it goes idle. Waking it takes longer
 * than `connectionTimeoutMillis`, so the first request after a quiet period
 * fails with `Connection terminated due to connection timeout` — and because
 * every request resolves its session, that is every route, not one page.
 * `durationMs=5006` against a 5000ms timeout is the signature.
 *
 * Raising the timeout alone only moves the cliff: it makes the warm case wait
 * longer to discover a database that is genuinely unreachable, and a compute
 * that takes longer than the new number still fails. Retrying is the fix,
 * because the second attempt arrives at a compute that the first one woke.
 *
 * Two bounds, because a serverless function is killed from outside:
 *
 *   - `attempts` caps the work,
 *   - `budgetMs` caps the wall clock, and is checked BEFORE sleeping so the
 *     helper cannot overshoot it while waiting to try again.
 *
 * The defaults allow two 5s attempts plus backoff (~10.2s) before the budget
 * stops a third. That covers a wake of up to roughly ten seconds, which is the
 * common case. It does NOT rescue a pathologically slow wake: no in-request
 * retry can, because the serverless function is killed from outside long
 * before the compute answers. The retry removes the cliff, it does not move
 * the database.
 *
 * Only connection-acquisition failures are retried. A query that fails once
 * connected is the caller's problem — `withTransaction` owns serialization
 * retries, and replaying arbitrary statements here would be unsafe.
 */

const RETRYABLE = [
  'connection terminated due to connection timeout',
  'connection terminated unexpectedly',
  'timeout exceeded when trying to connect',
  'econnreset',
  'econnrefused',
  'etimedout',
];

export function isRetryableConnectionError(error: unknown): boolean {
  let current: unknown = error;
  // pg wraps, and so does Drizzle: the useful text is often on `.cause`.
  for (let depth = 0; current && depth < 5; depth++) {
    const message = (current as { message?: unknown })?.message;
    if (typeof message === 'string') {
      const lower = message.toLowerCase();
      if (RETRYABLE.some((needle) => lower.includes(needle))) return true;
    }
    current = (current as { cause?: unknown })?.cause;
  }
  return false;
}

export type ConnectRetryOptions = {
  attempts?: number;
  budgetMs?: number;
  backoffMs?: readonly number[];
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
};

export async function acquireWithRetry<T>(
  acquire: () => Promise<T>,
  options: ConnectRetryOptions = {}
): Promise<T> {
  const attempts = options.attempts ?? 3;
  const budgetMs = options.budgetMs ?? 12_000;
  const backoff = options.backoffMs ?? [150, 400];
  const sleep = options.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = options.now ?? Date.now;

  const started = now();
  let lastError: unknown;

  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const connection = await acquire();
      if (attempt > 1) {
        logger.info('database.connect_recovered', { attempt, elapsedMs: now() - started });
      }
      return connection;
    } catch (error) {
      lastError = error;
      if (!isRetryableConnectionError(error)) throw error;

      const isLast = attempt === attempts;
      const pause = backoff[Math.min(attempt - 1, backoff.length - 1)];
      // Checked before sleeping: waiting past the budget to then try anyway
      // is exactly the overshoot the budget exists to prevent.
      if (isLast || now() - started + pause >= budgetMs) {
        logger.warn('database.connect_exhausted', {
          attempts: attempt,
          elapsedMs: now() - started,
        });
        throw error;
      }

      logger.warn('database.connect_retry', { attempt, elapsedMs: now() - started });
      await sleep(pause);
    }
  }

  throw lastError;
}

/* ------------------------------------------------------------------ *
 *  Pool wiring
 * ------------------------------------------------------------------ */

type AnyPool = { connect: (...args: never[]) => unknown };

/**
 * Retries connection acquisition for every query the pool serves.
 *
 * `connect` is the right seam rather than `query`, for two reasons. It is the
 * only place a statement has provably NOT run, so a retry cannot re-execute a
 * write. And `pg`'s own `Pool.query` is implemented as `this.connect(cb)`, so
 * wrapping `connect` covers the ordinary query path, the transaction path and
 * any direct checkout, in one place.
 *
 * BOTH call forms have to be handled. An earlier version of this wrapper
 * delegated the callback form through untouched on the reasoning that nothing
 * here used it — which was wrong: `Pool.query` uses it internally, so the
 * retry was dead on the one path that matters. A production build caught it
 * by failing to prerender `/sitemap.xml` against a cold compute.
 *
 * The callback contract mirrors `pg`: `(err)` on failure, and
 * `(null, client, release)` on success, where `release` is the client's own,
 * so a caller that releases through the third argument still returns the
 * connection to this pool.
 */
export function withConnectRetry<P extends AnyPool>(
  pool: P,
  options: ConnectRetryOptions = {}
): P {
  const original = pool.connect.bind(pool) as (...args: unknown[]) => unknown;

  (pool as { connect: unknown }).connect = function connect(...args: unknown[]) {
    const callback = args[0];

    if (typeof callback !== 'function') {
      return acquireWithRetry(() => original() as Promise<unknown>, options);
    }

    const done = callback as (error?: unknown, client?: unknown, release?: unknown) => void;
    void acquireWithRetry(() => original() as Promise<unknown>, options).then(
      (client) => {
        const release = (client as { release?: unknown }).release;
        done(
          null,
          client,
          typeof release === 'function' ? release.bind(client) : undefined
        );
      },
      (error) => done(error)
    );
    return undefined;
  };

  return pool;
}
