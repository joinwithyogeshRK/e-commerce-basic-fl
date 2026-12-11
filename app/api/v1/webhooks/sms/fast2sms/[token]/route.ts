import { timingSafeEqual } from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { env } from '@/core/config/env';
import { correlationId } from '@/core/ids';
import { log, runWithContext } from '@/core/observability/context';
import { parseFast2SmsReport } from '@/core/sms/delivery-report';
import { ingestDeliveryReport } from '@/modules/identity/sms-delivery-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Fast2SMS delivery-report webhook.
 *
 * ── Authenticity ────────────────────────────────────────────────────────────
 * Fast2SMS offers NO signature, HMAC, bearer token, shared secret or
 * configurable header (verified against docs.fast2sms.com on 11 Dec 2026 —
 * the dashboard exposes only url, method and encoding). There is therefore no
 * way to cryptographically prove a request came from them. Three compensating
 * controls apply instead:
 *
 *   1. Secret URL path segment, compared in constant time. This is the only
 *      authentication channel the provider supports. It is a capability URL:
 *      it leaks if the URL leaks, so it is rotatable and never logged.
 *   2. Per-message HMAC in udf1/udf2 — values WE set when sending and the
 *      provider echoes back. A forger cannot produce a valid HMAC without
 *      AUTH_SECRET, so an unauthenticated event is recorded but flagged.
 *   3. Blast-radius containment: this path is observability only. It cannot
 *      authenticate anyone, consume or revive an OTP, or create a session.
 *      The worst a successful forgery achieves is a wrong delivery status on
 *      a dashboard.
 *
 * Control 3 is the real mitigation. The other two raise the cost; only the
 * third bounds the damage.
 *
 * ── Response policy ─────────────────────────────────────────────────────────
 * Any request that gets past the token returns 200, including duplicates and
 * unknown request ids. Fast2SMS retries on non-2xx (`post_attempt` is in the
 * payload), and retrying a report we have deliberately rejected would just
 * generate load. The outcome is recorded either way.
 */
export async function POST(
  req: NextRequest,
  segment: { params: Promise<{ token: string }> }
) {
  const requestId = correlationId();

  return runWithContext({ requestId, correlationId: requestId }, async () => {
    const { token } = await segment.params;

    if (!tokenMatches(token)) {
      // Deliberately terse and 404, not 401: an unauthenticated prober should
      // not learn that this path exists.
      log().warn('sms.dlr_bad_token', {
        sourceIp: clientIp(req),
        userAgent: req.headers.get('user-agent')?.slice(0, 120),
      });
      return NextResponse.json({ ok: false }, { status: 404 });
    }

    let payload: Record<string, unknown>;
    try {
      payload = await readPayload(req);
    } catch {
      return NextResponse.json({ ok: false, error: 'unparseable_payload' }, { status: 400 });
    }

    const report = parseFast2SmsReport(payload);
    if (!report) {
      log().warn('sms.dlr_malformed', { sourceIp: clientIp(req) });
      return NextResponse.json({ ok: false, error: 'missing_request_id_or_status' }, { status: 400 });
    }

    const outcome = await ingestDeliveryReport(report, {
      sourceIp: clientIp(req),
      rawPayload: payload,
    });

    return NextResponse.json(
      { ok: true, duplicate: outcome.duplicate, applied: outcome.applied },
      { status: 200, headers: { 'cache-control': 'no-store' } }
    );
  });
}

function tokenMatches(provided: string): boolean {
  const expected = env.SMS_WEBHOOK_TOKEN;
  if (!expected) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Fast2SMS can be configured to post JSON or form-encoded bodies. */
async function readPayload(req: NextRequest): Promise<Record<string, unknown>> {
  const contentType = req.headers.get('content-type') ?? '';

  if (contentType.includes('application/json')) {
    return (await req.json()) as Record<string, unknown>;
  }
  if (contentType.includes('application/x-www-form-urlencoded')) {
    return Object.fromEntries((await req.formData()).entries()) as Record<string, unknown>;
  }
  // Unlabelled body: try JSON, then form.
  const text = await req.text();
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return Object.fromEntries(new URLSearchParams(text).entries());
  }
}

function clientIp(req: NextRequest): string | undefined {
  return (
    req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    req.headers.get('x-real-ip') ||
    undefined
  );
}
