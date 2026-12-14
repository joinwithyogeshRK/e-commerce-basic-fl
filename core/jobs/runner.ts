import { randomUUID } from 'node:crypto';
import { lt } from 'drizzle-orm';
import { getDb } from '../db/client';
import { rateLimitCounters, sessions } from '../db/schema';
import { log, runWithContext } from '../observability/context';
import { claimJobs, completeJob, failJob, reapStuckJobs } from './queue';
import { jobPayloads, JOB_TYPES, type JobHandler, type JobType } from './types';
import { expireStaleReservations } from '@/modules/inventory/reservation-service';
import { purgeExpiredIdempotencyRecords } from '../http/idempotency';
import { purgeExpiredOtpChallenges } from '@/modules/identity/otp-service';
import { expireUnreportedDeliveries } from '@/modules/identity/sms-delivery-service';
import { reconcileInventoryBalances } from '@/modules/inventory/reconciliation';
import { purgeExpiredGuestCarts } from '@/modules/cart/cleanup-service';
import { expireUnpaidOrders } from '@/modules/orders/order-service';

/** Handler registry. A job type with no handler fails loudly rather than silently. */
const handlers: { [K in JobType]?: JobHandler<K> } = {
  [JOB_TYPES.EXPIRE_RESERVATIONS]: async (payload) => {
    const released = await expireStaleReservations(payload.batchSize);
    return { summary: { released } };
  },
  [JOB_TYPES.PURGE_IDEMPOTENCY]: async () => {
    const purged = await purgeExpiredIdempotencyRecords();
    return { summary: { purged } };
  },
  [JOB_TYPES.PURGE_RATE_LIMITS]: async () => {
    const rows = await getDb()
      .delete(rateLimitCounters)
      .where(lt(rateLimitCounters.expiresAt, new Date()))
      .returning({ bucket: rateLimitCounters.bucket });
    return { summary: { purged: rows.length } };
  },
  [JOB_TYPES.PURGE_EXPIRED_SESSIONS]: async () => {
    const rows = await getDb()
      .delete(sessions)
      .where(lt(sessions.expiresAt, new Date(Date.now() - 7 * 86_400_000)))
      .returning({ id: sessions.id });
    return { summary: { purged: rows.length } };
  },
  [JOB_TYPES.PURGE_OTP_CHALLENGES]: async (payload) => {
    // auth_events keeps the durable record, so deleting spent challenges
    // loses nothing forensically.
    const purged = await purgeExpiredOtpChallenges(payload.retentionHours * 3_600_000);
    return { summary: { purged } };
  },
  [JOB_TYPES.EXPIRE_UNREPORTED_SMS]: async (payload) => {
    // Retires rows stuck in `provider_accepted` so the delivery dashboard
    // stops overstating how many messages actually landed.
    const retired = await expireUnreportedDeliveries(payload.windowMinutes * 60_000);
    return { summary: { retired } };
  },
  [JOB_TYPES.EXPIRE_UNPAID_ORDERS]: async (payload) => {
    // Releases stock held by orders whose payment window lapsed, and cancels
    // them so a customer is never shown an order that cannot ship.
    const summary = await expireUnpaidOrders(payload.batchSize);
    return { summary };
  },
  [JOB_TYPES.PURGE_GUEST_CARTS]: async (payload) => {
    // Guest carts and wishlists past their recorded expiry. Never touches a
    // row owned by a signed-in customer.
    const summary = await purgeExpiredGuestCarts(payload.batchSize);
    return { summary };
  },
  [JOB_TYPES.RECONCILE_INVENTORY]: async (payload) => {
    const drift = await reconcileInventoryBalances(payload.variantId);
    return { summary: { driftRows: drift.length, drift: drift.slice(0, 20) } };
  },
};

export type RunSummary = {
  workerId: string;
  claimed: number;
  succeeded: number;
  failed: number;
  reaped: number;
  durationMs: number;
};

/**
 * Processes one batch.
 *
 * Invoked by a scheduler (Vercel Cron in production, `npm run jobs:run`
 * locally) rather than by a long-lived daemon, because serverless has no
 * always-on process to host one. The queue is durable, so a missed tick only
 * delays work; it never loses it.
 */
export async function runJobBatch(options: { limit?: number; queue?: string } = {}): Promise<RunSummary> {
  const workerId = `worker_${randomUUID().slice(0, 8)}`;
  const started = Date.now();

  const reaped = await reapStuckJobs();
  const jobs = await claimJobs(workerId, options.limit ?? 10, options.queue ?? 'default');

  let succeeded = 0;
  let failed = 0;

  for (const job of jobs) {
    await runWithContext(
      { correlationId: job.correlationId ?? undefined },
      async () => {
        const handler = handlers[job.type as JobType] as JobHandler | undefined;
        try {
          if (!handler) throw new Error(`No handler registered for job type "${job.type}"`);

          const schema = jobPayloads[job.type as JobType];
          const parsed = schema.safeParse(job.payload);
          if (!parsed.success) {
            throw new Error(`Invalid stored payload: ${JSON.stringify(parsed.error.issues)}`);
          }

          const result = await handler(parsed.data as never, {
            jobId: job.id,
            attempt: job.attempts,
          });
          await completeJob(job.id, result?.summary);
          succeeded++;
          log().info('job.succeeded', { jobId: job.id, type: job.type, attempt: job.attempts });
        } catch (e) {
          failed++;
          await failJob(job, e);
        }
      }
    );
  }

  const summary: RunSummary = {
    workerId,
    claimed: jobs.length,
    succeeded,
    failed,
    reaped,
    durationMs: Date.now() - started,
  };

  if (jobs.length > 0) log().info('job.batch_complete', { ...summary });
  return summary;
}
