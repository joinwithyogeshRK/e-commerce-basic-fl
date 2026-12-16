import { NextResponse, type NextRequest } from 'next/server';
import { AppError } from '@/core/errors/app-error';
import { correlationId } from '@/core/ids';
import { log, runWithContext } from '@/core/observability/context';
import { handleRazorpayWebhook } from '@/modules/payments/payment-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Razorpay webhook — the only path by which an order becomes paid.
 *
 * ── Why this bypasses `route()` ─────────────────────────────────────────────
 * The signature is an HMAC over the request body **as sent**. The wrapper
 * parses JSON and hands the handler an object; re-serialising it changes
 * whitespace and key order and the digest no longer matches. So this reads
 * `req.text()` and verifies the bytes before anything interprets them.
 *
 * It gains nothing from the wrapper anyway: there is no session to resolve
 * (Razorpay has no cookie), no body schema to validate before the signature
 * is known good, and the authenticity check *is* the authentication.
 *
 * ── What it answers ─────────────────────────────────────────────────────────
 * 200 as soon as the event is understood, including for events deliberately
 * ignored. Razorpay retries non-2xx with backoff, and retrying a
 * `payment.failed` we have already recorded achieves nothing but noise.
 *
 * 400 only for an invalid signature or an unparseable body — a caller who
 * cannot sign should be told plainly, and no detail about which check failed.
 *
 * Capture is idempotent downstream (`confirmOrderPayment` returns early when
 * an order is already paid), which matters because Razorpay will redeliver.
 */
export async function POST(req: NextRequest): Promise<NextResponse> {
  const requestId = correlationId();

  return runWithContext({ requestId, correlationId: requestId }, async () => {
    // Bytes first. Nothing below may interpret them until the HMAC matches.
    const rawBody = await req.text();
    const signature = req.headers.get('x-razorpay-signature');

    try {
      const result = await handleRazorpayWebhook(rawBody, signature);
      return NextResponse.json({ ok: true, ...result }, { status: 200 });
    } catch (error) {
      const appError = error instanceof AppError ? error : null;

      if (appError?.code === 'VALIDATION_FAILED') {
        log().warn('payments.webhook_rejected', { requestId });
        return NextResponse.json({ ok: false, error: 'rejected' }, { status: 400 });
      }

      if (appError?.code === 'DEPENDENCY_UNAVAILABLE') {
        // Payments are not configured here. Say so with a retryable status so
        // a delivery is not consumed before the keys exist.
        log().warn('payments.webhook_unconfigured', { requestId });
        return NextResponse.json({ ok: false, error: 'not configured' }, { status: 503 });
      }

      log().error('payments.webhook_failed', {
        requestId,
        error: error instanceof Error ? error.message : String(error),
      });
      // 500 so Razorpay retries — a transient database failure must not lose
      // the only notification that money moved.
      return NextResponse.json({ ok: false, error: 'internal' }, { status: 500 });
    }
  });
}
