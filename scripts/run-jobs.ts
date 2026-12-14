import '@/core/config/load-env';
import { runJobBatch } from '@/core/jobs/runner';
import { enqueue } from '@/core/jobs/queue';
import { JOB_TYPES } from '@/core/jobs/types';
import { closeDb } from '@/core/db/client';

/**
 * Local job worker.
 *
 * In production a scheduler calls POST /api/v1/jobs/run on a cron. This script
 * is the same code path for development, plus `--seed` to enqueue the
 * recurring maintenance jobs once.
 */
async function main() {
  if (process.argv.includes('--seed')) {
    await enqueue(JOB_TYPES.EXPIRE_RESERVATIONS, { batchSize: 200 }, { uniqueKey: 'recurring:expire' });
    await enqueue(JOB_TYPES.PURGE_IDEMPOTENCY, {}, { uniqueKey: 'recurring:purge-idem' });
    await enqueue(JOB_TYPES.PURGE_RATE_LIMITS, {}, { uniqueKey: 'recurring:purge-rl' });
    await enqueue(JOB_TYPES.PURGE_EXPIRED_SESSIONS, {}, { uniqueKey: 'recurring:purge-sessions' });
    await enqueue(JOB_TYPES.PURGE_OTP_CHALLENGES, { retentionHours: 24 }, { uniqueKey: 'recurring:purge-otp' });
    await enqueue(JOB_TYPES.EXPIRE_UNREPORTED_SMS, { windowMinutes: 30 }, { uniqueKey: 'recurring:expire-dlr' });
    // Reports balance-vs-ledger drift. Report-only: it never repairs stock,
    // because a silent repair would erase the evidence of whatever wrote the
    // wrong number. `uniqueKey` makes a duplicate enqueue a no-op.
    await enqueue(JOB_TYPES.RECONCILE_INVENTORY, {}, { uniqueKey: 'recurring:reconcile-inventory' });
    // Expired guest carts and wishlists. Bounded batches; safe to repeat.
    await enqueue(
      JOB_TYPES.PURGE_GUEST_CARTS,
      { batchSize: 200 },
      { uniqueKey: 'recurring:purge-guest-carts' }
    );
    // Unpaid orders whose stock reservation lapsed. Must run at least as
    // often as the reservation TTL (15 minutes) to be useful.
    await enqueue(
      JOB_TYPES.EXPIRE_UNPAID_ORDERS,
      { batchSize: 100 },
      { uniqueKey: 'recurring:expire-unpaid-orders' }
    );
    console.log('[jobs] recurring jobs enqueued');
  }

  const summary = await runJobBatch({ limit: 25 });
  console.log('[jobs]', JSON.stringify(summary));
  await closeDb();
}

main().catch((e) => {
  console.error('[jobs] FAILED', e);
  process.exit(1);
});
