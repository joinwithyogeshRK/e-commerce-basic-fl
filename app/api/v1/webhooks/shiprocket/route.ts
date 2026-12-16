import { NextResponse, type NextRequest } from 'next/server';
import { AppError } from '@/core/errors/app-error';
import { correlationId } from '@/core/ids';
import { log, runWithContext } from '@/core/observability/context';
import { handleShiprocketWebhook } from '@/modules/shipping/shipping-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Shiprocket status push.
 *
 * Bypasses `route()` for the same reason the Razorpay webhook does: it reads
 * the raw body. Here the reason is weaker — Shiprocket authenticates with a
 * shared secret header rather than a body signature — but keeping both
 * webhooks shaped identically means the next one is obvious too.
 *
 * 200 for anything understood, including scans for parcels we do not know
 * about: a courier aggregator retrying forever because two environments share
 * a webhook URL helps nobody.
 */
export async function POST(req: NextRequest): Promise<NextResponse> {
  const requestId = correlationId();

  return runWithContext({ requestId, correlationId: requestId }, async () => {
    const rawBody = await req.text();
    const apiKey = req.headers.get('x-api-key');

    try {
      const result = await handleShiprocketWebhook(rawBody, apiKey);
      return NextResponse.json({ ok: true, ...result }, { status: 200 });
    } catch (error) {
      const appError = error instanceof AppError ? error : null;

      if (appError?.code === 'VALIDATION_FAILED') {
        log().warn('shipping.webhook_rejected', { requestId });
        return NextResponse.json({ ok: false, error: 'rejected' }, { status: 400 });
      }

      if (appError?.code === 'DEPENDENCY_UNAVAILABLE') {
        log().warn('shipping.webhook_unconfigured', { requestId });
        return NextResponse.json({ ok: false, error: 'not configured' }, { status: 503 });
      }

      log().error('shipping.webhook_failed', {
        requestId,
        error: error instanceof Error ? error.message : String(error),
      });
      // 500 so Shiprocket retries — losing a delivery scan loses the only
      // record that a parcel moved.
      return NextResponse.json({ ok: false, error: 'internal' }, { status: 500 });
    }
  });
}
