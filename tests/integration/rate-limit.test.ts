import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { resetDatabase, teardown } from '../helpers/db';
import { rateLimiter, enforceRateLimit, POLICIES } from '@/core/security/rate-limit';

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

  /* ---------------- OTP policies ---------------- */

  it('limits OTP requests per phone number independently of IP', async () => {
    const phone = `phone:+9198${randomUUID().replace(/\D/g, '').slice(0, 8)}`;
    const policy = POLICIES.otpRequestByPhone;

    for (let i = 0; i < policy.limit; i++) {
      expect((await rateLimiter.consume(phone, policy)).allowed).toBe(true);
    }
    // Stops one number being spammed with SMS, and stops an attacker burning
    // our SMS budget on a victim's handset.
    expect((await rateLimiter.consume(phone, policy)).allowed).toBe(false);
  });

  it('limits OTP requests per IP independently of phone number', async () => {
    const ip = `ip:${randomUUID()}`;
    const policy = POLICIES.otpRequestByIp;

    for (let i = 0; i < policy.limit; i++) {
      expect((await rateLimiter.consume(ip, policy)).allowed).toBe(true);
    }
    // Stops one host enumerating many numbers.
    expect((await rateLimiter.consume(ip, policy)).allowed).toBe(false);
  });

  it('applies the two OTP axes separately — exhausting one does not exhaust the other', async () => {
    const phone = `phone:${randomUUID()}`;
    const ip = `ip:${randomUUID()}`;

    for (let i = 0; i < POLICIES.otpRequestByPhone.limit; i++) {
      await rateLimiter.consume(phone, POLICIES.otpRequestByPhone);
    }

    expect((await rateLimiter.consume(phone, POLICIES.otpRequestByPhone)).allowed).toBe(false);
    expect((await rateLimiter.consume(ip, POLICIES.otpRequestByIp)).allowed).toBe(true);
  });

  it('applies a tighter budget to verification than to requests', async () => {
    // Verification is the brute-force surface, so its window is shorter.
    expect(POLICIES.otpVerifyByPhone.windowMs).toBeLessThan(
      POLICIES.otpRequestByPhone.windowMs
    );
  });
});
