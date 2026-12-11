import { sql } from 'drizzle-orm';
import { getDb } from '../db/client';
import { rateLimitCounters } from '../db/schema';
import { env } from '../config/env';
import { AppError } from '../errors/app-error';
import { log } from '../observability/context';

/**
 * Rate limiting behind an interface.
 *
 * The default implementation is a fixed-window counter in Postgres. It is not
 * the ideal store — Redis is — but it is the store this application already
 * operates, the write volume is bounded by request volume on a handful of
 * sensitive endpoints, and a single atomic UPSERT gives a correct count under
 * concurrency without a second piece of infrastructure.
 *
 * Fixed windows allow up to 2x the limit across a window boundary. That is
 * acceptable for abuse mitigation; it would not be for billing. `RateLimiter`
 * is the seam to swap in a sliding-window Redis implementation.
 */

export type RateLimitResult = {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetAt: Date;
  retryAfterSeconds: number;
};

export interface RateLimiter {
  consume(identifier: string, policy: RateLimitPolicy): Promise<RateLimitResult>;
}

export type RateLimitPolicy = {
  name: string;
  limit: number;
  windowMs: number;
};

/** Policies for the endpoints that actually need protection. */
export const POLICIES = {
  /**
   * OTP request, limited on two independent axes:
   *   byPhone — stops one number being spammed with SMS (and stops an
   *             attacker burning our SMS budget on a victim's handset)
   *   byIp    — stops one host enumerating many numbers
   * Both are enforced; either can reject.
   */
  otpRequestByPhone: { name: 'otp_req_phone', limit: 5, windowMs: 60 * 60_000 },
  otpRequestByIp: { name: 'otp_req_ip', limit: 20, windowMs: 60 * 60_000 },
  /** Verification is the brute-force surface, so it is tighter still. */
  otpVerifyByPhone: { name: 'otp_verify_phone', limit: 10, windowMs: 15 * 60_000 },
  otpVerifyByIp: { name: 'otp_verify_ip', limit: 50, windowMs: 15 * 60_000 },
  checkout: { name: 'checkout', limit: 20, windowMs: 60_000 },
  writeApi: { name: 'write_api', limit: 120, windowMs: 60_000 },
  readApi: { name: 'read_api', limit: 600, windowMs: 60_000 },
  search: { name: 'search', limit: 120, windowMs: 60_000 },
} as const satisfies Record<string, RateLimitPolicy>;

class PostgresRateLimiter implements RateLimiter {
  async consume(identifier: string, policy: RateLimitPolicy): Promise<RateLimitResult> {
    const now = Date.now();
    const windowStart = Math.floor(now / policy.windowMs) * policy.windowMs;
    const resetAt = new Date(windowStart + policy.windowMs);
    const bucket = `${policy.name}:${identifier}:${windowStart}`;

    const db = getDb();

    // Atomic: concurrent requests serialise on the primary key.
    const [row] = await db
      .insert(rateLimitCounters)
      .values({ bucket, count: 1, expiresAt: resetAt })
      .onConflictDoUpdate({
        target: rateLimitCounters.bucket,
        set: { count: sql`${rateLimitCounters.count} + 1` },
      })
      .returning({ count: rateLimitCounters.count });

    const count = row?.count ?? 1;
    const allowed = count <= policy.limit;

    if (!allowed) {
      log().warn('rate_limit.exceeded', { policy: policy.name, identifier, count });
    }

    return {
      allowed,
      limit: policy.limit,
      remaining: Math.max(0, policy.limit - count),
      resetAt,
      retryAfterSeconds: Math.max(1, Math.ceil((resetAt.getTime() - now) / 1000)),
    };
  }
}

/** Used when RATE_LIMIT_ENABLED=false (local development, some tests). */
class NoopRateLimiter implements RateLimiter {
  async consume(_: string, policy: RateLimitPolicy): Promise<RateLimitResult> {
    return {
      allowed: true,
      limit: policy.limit,
      remaining: policy.limit,
      resetAt: new Date(Date.now() + policy.windowMs),
      retryAfterSeconds: 0,
    };
  }
}

export const rateLimiter: RateLimiter = env.RATE_LIMIT_ENABLED
  ? new PostgresRateLimiter()
  : new NoopRateLimiter();

export function rateLimitHeaders(r: RateLimitResult): Record<string, string> {
  return {
    'RateLimit-Limit': String(r.limit),
    'RateLimit-Remaining': String(r.remaining),
    'RateLimit-Reset': String(Math.ceil(r.resetAt.getTime() / 1000)),
    ...(r.allowed ? {} : { 'Retry-After': String(r.retryAfterSeconds) }),
  };
}

export async function enforceRateLimit(
  identifier: string,
  policy: RateLimitPolicy
): Promise<Record<string, string>> {
  const result = await rateLimiter.consume(identifier, policy);
  const headers = rateLimitHeaders(result);
  if (!result.allowed) {
    throw new AppError('RATE_LIMITED', 'Too many requests. Please slow down.', {
      details: { retryAfterSeconds: result.retryAfterSeconds },
    });
  }
  return headers;
}
