import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { resetDatabase, teardown, db } from '../helpers/db';
import { withIdempotency } from '@/core/http/idempotency';
import { idempotencyRecords } from '@/core/db/schema';
import { eq } from 'drizzle-orm';

describe('idempotent command execution', () => {
  beforeEach(async () => {
    await resetDatabase();
  });
  afterAll(async () => {
    await teardown();
  });

  it('executes once and replays the stored response on retry', async () => {
    const key = randomUUID();
    let executions = 0;

    const run = () =>
      withIdempotency({ scope: 'orders.create', key, payload: { cartId: 'c1' } }, async () => {
        executions++;
        return { value: { orderId: 'order-1' }, resourceId: undefined };
      });

    const first = await run();
    const second = await run();

    expect(executions).toBe(1);
    expect(first.status).toBe('executed');
    expect(second.status).toBe('replayed');
    expect(second.value).toEqual({ orderId: 'order-1' });
  });

  it('runs the operation exactly once when 8 duplicate requests arrive together', async () => {
    const key = randomUUID();
    let executions = 0;

    const results = await Promise.allSettled(
      Array.from({ length: 8 }, () =>
        withIdempotency({ scope: 'orders.create', key, payload: { cartId: 'c1' } }, async () => {
          executions++;
          // Simulate real work so the losers genuinely overlap the winner.
          await new Promise((r) => setTimeout(r, 60));
          return { value: { orderId: 'order-x' } };
        })
      )
    );

    expect(executions).toBe(1);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');

    // Exactly one winner executes; the rest either replay or are told to retry.
    expect(fulfilled.length + rejected.length).toBe(8);
    expect(fulfilled.length).toBeGreaterThanOrEqual(1);
    for (const r of rejected) {
      expect((r as PromiseRejectedResult).reason.code).toBe('CONFLICT');
    }
  });

  it('rejects the same key reused with a different payload', async () => {
    const key = randomUUID();
    await withIdempotency({ scope: 'orders.create', key, payload: { cartId: 'a' } }, async () => ({
      value: { ok: 1 },
    }));

    await expect(
      withIdempotency({ scope: 'orders.create', key, payload: { cartId: 'DIFFERENT' } }, async () => ({
        value: { ok: 2 },
      }))
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_KEY_REUSED' });
  });

  it('lets a legitimate retry proceed after a failed attempt', async () => {
    const key = randomUUID();
    let attempts = 0;

    await expect(
      withIdempotency({ scope: 'orders.create', key, payload: { x: 1 } }, async () => {
        attempts++;
        throw new Error('downstream exploded');
      })
    ).rejects.toThrow('downstream exploded');

    const [record] = await db()
      .select()
      .from(idempotencyRecords)
      .where(eq(idempotencyRecords.key, key));
    expect(record.status).toBe('failed');

    const retry = await withIdempotency(
      { scope: 'orders.create', key, payload: { x: 1 } },
      async () => {
        attempts++;
        return { value: { recovered: true } };
      }
    );

    expect(attempts).toBe(2);
    expect(retry.status).toBe('executed');
    expect(retry.value).toEqual({ recovered: true });
  });

  it('isolates the same key across different scopes', async () => {
    const key = randomUUID();
    const a = await withIdempotency({ scope: 'orders.create', key, payload: {} }, async () => ({
      value: { from: 'orders' },
    }));
    const b = await withIdempotency({ scope: 'returns.create', key, payload: {} }, async () => ({
      value: { from: 'returns' },
    }));

    expect(a.value).toEqual({ from: 'orders' });
    expect(b.value).toEqual({ from: 'returns' });
  });
});
