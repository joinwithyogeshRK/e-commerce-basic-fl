import { NextResponse, type NextRequest } from 'next/server';
import { timingSafeEqual } from 'node:crypto';
import { env } from '@/core/config/env';
import { runJobBatch } from '@/core/jobs/runner';
import { runWithContext, log } from '@/core/observability/context';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * Job tick endpoint, called by the scheduler (Vercel Cron in production,
 * `npm run jobs:run` locally).
 *
 * Protected by a shared secret rather than a session: the caller is
 * infrastructure, not a user. Comparison is constant-time so the token cannot
 * be recovered byte-by-byte through response timing.
 */
export async function POST(req: NextRequest) {
  const provided = req.headers.get('authorization')?.replace(/^Bearer\s+/i, '') ?? '';
  const expected = env.JOB_RUNNER_TOKEN;

  if (!expected) {
    return NextResponse.json(
      { ok: false, error: 'JOB_RUNNER_TOKEN is not configured' },
      { status: 503 }
    );
  }

  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    log().warn('jobs.unauthorized_run_attempt');
    return NextResponse.json({ ok: false, error: 'Unauthorized' }, { status: 401 });
  }

  return runWithContext({}, async () => {
    const summary = await runJobBatch({ limit: 25 });
    return NextResponse.json({ ok: true, data: summary }, { headers: { 'cache-control': 'no-store' } });
  });
}
