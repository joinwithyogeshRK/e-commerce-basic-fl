import { describe, expect, it } from 'vitest';
import {
  acquireWithRetry,
  isRetryableConnectionError,
  withConnectRetry,
} from '@/core/db/connect-retry';
import { applyCartLoad, type CartLoadState } from '@/components/cart/cart-state';

/**
 * Two halves of the same incident.
 *
 * A suspended Neon compute takes longer to wake than `connectionTimeoutMillis`,
 * so the first request after a quiet period failed to acquire a connection.
 * Because `route()` resolves the session before any handler runs, that broke
 * every route rather than one page. And when the failing route was
 * `/api/v1/cart`, the provider turned the 500 into "your bag is empty" for a
 * customer whose bag had items in it.
 */

/* ------------------------------------------------------------------ *
 *  1. Connection acquisition retries
 * ------------------------------------------------------------------ */

const coldStart = () =>
  Object.assign(new Error('Connection terminated due to connection timeout'), {});

/** How pg + Drizzle actually present it: the useful text is on `.cause`. */
const wrapped = () =>
  Object.assign(new Error('Failed query'), { cause: coldStart() });

describe('connection acquisition', () => {
  const instant = { sleep: async () => {}, now: () => 0 };

  it('recovers when the first attempt times out on a cold compute', async () => {
    let calls = 0;
    const connection = await acquireWithRetry(async () => {
      calls += 1;
      if (calls === 1) throw coldStart();
      return 'connection';
    }, instant);

    expect(connection).toBe('connection');
    expect(calls).toBe(2);
  });

  it('sees through the wrapper Drizzle puts around the driver error', async () => {
    let calls = 0;
    await acquireWithRetry(async () => {
      calls += 1;
      if (calls === 1) throw wrapped();
      return 'connection';
    }, instant);
    expect(calls).toBe(2);
  });

  it('does not retry a failure that is not about connecting', async () => {
    let calls = 0;
    await expect(
      acquireWithRetry(async () => {
        calls += 1;
        throw new Error('syntax error at or near "slect"');
      }, instant)
    ).rejects.toThrow(/syntax error/);

    // Retrying an arbitrary failure is how a bounded retry becomes an outage.
    expect(calls).toBe(1);
  });

  it('gives up after a bounded number of attempts', async () => {
    let calls = 0;
    await expect(
      acquireWithRetry(
        async () => {
          calls += 1;
          throw coldStart();
        },
        { ...instant, attempts: 3 }
      )
    ).rejects.toThrow(/connection timeout/);
    expect(calls).toBe(3);
  });

  it('stops before overshooting its wall-clock budget', async () => {
    // A serverless function is killed from outside, so the budget is checked
    // BEFORE sleeping: waiting past it to then try anyway is the overshoot it
    // exists to prevent.
    let clock = 0;
    let calls = 0;
    await expect(
      acquireWithRetry(
        async () => {
          calls += 1;
          clock += 3_000;
          throw coldStart();
        },
        {
          attempts: 10,
          budgetMs: 5_000,
          backoffMs: [150],
          sleep: async () => {},
          now: () => clock,
        }
      )
    ).rejects.toThrow();

    // One attempt puts the clock at 3000; 3000 + 150 < 5000 so a second runs.
    // That reaches 6000, which is already past the budget, so it stops there.
    expect(calls).toBe(2);
  });

  it('classifies the errors a cold compute actually produces', () => {
    expect(isRetryableConnectionError(coldStart())).toBe(true);
    expect(isRetryableConnectionError(wrapped())).toBe(true);
    expect(isRetryableConnectionError(new Error('Connection terminated unexpectedly'))).toBe(true);
    expect(isRetryableConnectionError(new Error('duplicate key value'))).toBe(false);
    expect(isRetryableConnectionError(null)).toBe(false);
  });
});

/* ------------------------------------------------------------------ *
 *  1b. The seam the pool actually uses
 * ------------------------------------------------------------------ */

/**
 * A stand-in for `pg.Pool`, faithful on the one point that matters: its
 * `query` is implemented as `this.connect(callback)`, exactly as pg's is.
 *
 * The first version of the wrapper passed the callback form straight through
 * on the reasoning that nothing here used it. `Pool.query` does, so the retry
 * never ran on the ordinary query path and a cold compute still 500'd. This
 * fake is what makes that a test failure rather than a build failure.
 */
function fakePool(failures: number) {
  let attempts = 0;
  const client = { released: 0, release() { this.released += 1; } };

  const pool = {
    get attempts() {
      return attempts;
    },
    client,
    connect(callback?: (e?: unknown, c?: unknown, release?: unknown) => void) {
      attempts += 1;
      const fail = attempts <= failures;
      if (!callback) {
        return fail
          ? Promise.reject(coldStart())
          : (Promise.resolve(client) as Promise<unknown>);
      }
      queueMicrotask(() => (fail ? callback(coldStart()) : callback(null, client, client.release)));
      return undefined;
    },
    query(): Promise<string> {
      return new Promise((resolve, reject) => {
        (this as { connect: (cb: (e?: unknown, c?: unknown) => void) => void }).connect(
          (e, c) => (e ? reject(e) : resolve((c as typeof client) ? 'rows' : 'none'))
        );
      });
    },
  };
  return pool;
}

describe('pool wiring', () => {
  const instant = { sleep: async () => {}, now: () => 0 };

  it('retries the callback form, which is the one pg.Pool.query uses', async () => {
    const pool = withConnectRetry(fakePool(1) as never, instant) as unknown as ReturnType<
      typeof fakePool
    >;

    await expect(pool.query()).resolves.toBe('rows');
    expect(pool.attempts).toBe(2);
  });

  it('retries the promise form a transaction checkout uses', async () => {
    const pool = withConnectRetry(fakePool(1) as never, instant) as unknown as ReturnType<
      typeof fakePool
    >;

    await expect(
      (pool.connect as unknown as () => Promise<unknown>)()
    ).resolves.toBeDefined();
    expect(pool.attempts).toBe(2);
  });

  it('hands back a release that still returns the connection to the pool', async () => {
    const pool = withConnectRetry(fakePool(0) as never, instant) as unknown as ReturnType<
      typeof fakePool
    >;

    const release = await new Promise<unknown>((resolve) =>
      (pool.connect as unknown as (cb: (e?: unknown, c?: unknown, r?: unknown) => void) => void)(
        (_e, _c, r) => resolve(r)
      )
    );

    expect(typeof release).toBe('function');
    (release as () => void)();
    // Leaking a connection would be worse than the bug being fixed.
    expect(pool.client.released).toBe(1);
  });

  it('surfaces the error to the callback once attempts are exhausted', async () => {
    const pool = withConnectRetry(fakePool(99) as never, { ...instant, attempts: 2 }) as unknown as ReturnType<
      typeof fakePool
    >;

    await expect(pool.query()).rejects.toThrow(/connection timeout/);
    expect(pool.attempts).toBe(2);
  });
});

/* ------------------------------------------------------------------ *
 *  2. A failed read is not an empty bag
 * ------------------------------------------------------------------ */

type FakeCart = { lines: string[] };
const EMPTY: FakeCart = { lines: [] };
const start: CartLoadState<FakeCart> = { status: 'loading', cart: EMPTY };

describe('cart load state', () => {
  it('does not report an empty bag when the first read fails', () => {
    const next = applyCartLoad(start, { ok: false });

    // The regression in one assertion: this was previously indistinguishable
    // from a bag the customer had emptied, and /cart rendered exactly that.
    expect(next.status).toBe('error');
    expect(next.status).not.toBe('ready');
  });

  it('keeps the last known bag when a later read fails', () => {
    const loaded = applyCartLoad(start, { ok: true, cart: { lines: ['a', 'b'] } });
    const afterFailure = applyCartLoad(loaded, { ok: false });

    // The original intent, preserved: stale beats empty.
    expect(afterFailure.status).toBe('ready');
    expect(afterFailure.cart.lines).toEqual(['a', 'b']);
  });

  it('reports a genuinely empty bag as ready, not as an error', () => {
    const next = applyCartLoad(start, { ok: true, cart: EMPTY });
    expect(next.status).toBe('ready');
    expect(next.cart.lines).toHaveLength(0);
  });

  it('recovers to ready when a retry succeeds after a failed first read', () => {
    const failed = applyCartLoad(start, { ok: false });
    const retried = applyCartLoad(failed, { ok: true, cart: { lines: ['a'] } });
    expect(retried.status).toBe('ready');
    expect(retried.cart.lines).toEqual(['a']);
  });
});
