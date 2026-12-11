import { NextResponse } from 'next/server';
import { sql } from 'drizzle-orm';
import { getDb } from '@/core/db/client';
import { env } from '@/core/config/env';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Health check for load balancers and uptime monitoring.
 *
 * Deliberately NOT wrapped in `route()`: it must answer even when the database
 * is down, and it must not be rate limited or require a session. It returns
 * 503 when a hard dependency is unavailable so an orchestrator can act on it.
 */
export async function GET() {
  const checks: Record<string, { ok: boolean; latencyMs?: number; error?: string }> = {};

  if (env.DATABASE_URL) {
    const started = Date.now();
    try {
      await getDb().execute(sql`select 1`);
      checks.database = { ok: true, latencyMs: Date.now() - started };
    } catch (e) {
      checks.database = {
        ok: false,
        latencyMs: Date.now() - started,
        error: e instanceof Error ? e.name : 'unknown',
      };
    }
  } else {
    checks.database = { ok: false, error: 'not_configured' };
  }

  const healthy = Object.values(checks).every((c) => c.ok);

  return NextResponse.json(
    {
      status: healthy ? 'ok' : 'degraded',
      env: env.APP_ENV,
      timestamp: new Date().toISOString(),
      checks,
    },
    { status: healthy ? 200 : 503, headers: { 'cache-control': 'no-store' } }
  );
}
