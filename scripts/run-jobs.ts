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
