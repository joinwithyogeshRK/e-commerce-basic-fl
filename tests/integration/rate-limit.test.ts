import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { resetDatabase, teardown } from '../helpers/db';
import { rateLimiter, enforceRateLimit } from '@/core/security/rate-limit';

const policy = { name: 'test_policy', limit: 5, windowMs: 60_000 };

describe('rate limiting', () => {
  beforeEach(async () => {
    await resetDatabase();
  });
  afterAll(async () => {
    await teardown();
  });

  it('allows up to the limit then blocks', async () => {
    const id = `ip:${randomUUID()}`;
    for (let i = 1; i <= 5; i++) {
      const r = await rateLimiter.consume(id, policy);
      expect(r.allowed).toBe(true);
      expect(r.remaining).toBe(5 - i);
    }
    const blocked = await rateLimiter.consume(id, policy);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0);
  });

  it('counts correctly when requests arrive concurrently', async () => {
    const id = `ip:${randomUUID()}`;
    // 20 simultaneous requests against a limit of 5: the UPSERT must serialise
    // so exactly 5 are allowed — no lost increments.
    const results = await Promise.all(
      Array.from({ length: 20 }, () => rateLimiter.consume(id, policy))
    );
    expect(results.filter((r) => r.allowed)).toHaveLength(5);
  });

  it('keeps separate identifiers independent', async () => {
    const a = `ip:${randomUUID()}`;
    const b = `ip:${randomUUID()}`;
    for (let i = 0; i < 5; i++) await rateLimiter.consume(a, policy);
    expect((await rateLimiter.consume(a, policy)).allowed).toBe(false);
    expect((await rateLimiter.consume(b, policy)).allowed).toBe(true);
  });

  it('throws a RATE_LIMITED AppError once the budget is spent', async () => {
    const id = `ip:${randomUUID()}`;
    for (let i = 0; i < 5; i++) await enforceRateLimit(id, policy);
    await expect(enforceRateLimit(id, policy)).rejects.toMatchObject({ code: 'RATE_LIMITED' });
  });
});
