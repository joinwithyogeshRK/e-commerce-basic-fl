import { z } from 'zod';

/**
 * Job registry.
 *
 * Every job declares a Zod schema for its payload. Payloads are written to the
 * database by one deployment and read by another, so they are validated on the
 * way in AND on the way out — a renamed field must fail loudly in the worker,
 * not corrupt data silently.
 */

export const JOB_TYPES = {
  EXPIRE_RESERVATIONS: 'inventory.expire_reservations',
  PURGE_IDEMPOTENCY: 'platform.purge_idempotency',
  PURGE_RATE_LIMITS: 'platform.purge_rate_limits',
  PURGE_EXPIRED_SESSIONS: 'identity.purge_expired_sessions',
  PURGE_OTP_CHALLENGES: 'identity.purge_otp_challenges',
  EXPIRE_UNREPORTED_SMS: 'identity.expire_unreported_sms',
  RECONCILE_INVENTORY: 'inventory.reconcile_balances',
  RECALCULATE_PRODUCT_RATING: 'catalog.recalculate_rating',
} as const;

export type JobType = (typeof JOB_TYPES)[keyof typeof JOB_TYPES];

export const jobPayloads = {
  [JOB_TYPES.EXPIRE_RESERVATIONS]: z.object({ batchSize: z.number().int().min(1).max(1000).default(200) }),
  [JOB_TYPES.PURGE_IDEMPOTENCY]: z.object({}).default({}),
  [JOB_TYPES.PURGE_RATE_LIMITS]: z.object({}).default({}),
  [JOB_TYPES.PURGE_EXPIRED_SESSIONS]: z.object({}).default({}),
  [JOB_TYPES.PURGE_OTP_CHALLENGES]: z
    .object({ retentionHours: z.number().int().min(1).max(168).default(24) })
    .default({ retentionHours: 24 }),
  [JOB_TYPES.EXPIRE_UNREPORTED_SMS]: z
    .object({ windowMinutes: z.number().int().min(1).max(1440).default(30) })
    .default({ windowMinutes: 30 }),
  [JOB_TYPES.RECONCILE_INVENTORY]: z.object({ variantId: z.string().uuid().optional() }),
  [JOB_TYPES.RECALCULATE_PRODUCT_RATING]: z.object({ productId: z.string().uuid() }),
} as const;

export type JobPayload<T extends JobType> = z.infer<(typeof jobPayloads)[T]>;

export type JobHandler<T extends JobType = JobType> = (
  payload: JobPayload<T>,
  ctx: { jobId: string; attempt: number }
) => Promise<{ summary?: Record<string, unknown> } | void>;
