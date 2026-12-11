import { and, eq, isNull, lt, sql } from 'drizzle-orm';
import { getDb } from '@/core/db/client';
import { withTransaction } from '@/core/db/transaction';
import { otpChallenges, smsDeliveryReports } from '@/core/db/schema';
import { log } from '@/core/observability/context';
import { maskPhone } from '@/core/security/otp';
import {
  eventFingerprint,
  verifyCorrelationSignature,
  scrubPayload,
  type NormalisedDeliveryReport,
} from '@/core/sms/delivery-report';

/**
 * Delivery report ingestion.
 *
 * ── Security posture ────────────────────────────────────────────────────────
 * This path is OBSERVABILITY ONLY, by design. A delivery report can never:
 *   - authenticate anyone
 *   - consume, extend, unlock or revive an OTP challenge
 *   - create a session, an account or a role grant
 *   - alter `consumed_at`, `attempts`, `locked_at` or `expires_at`
 *
 * It writes to the `delivery_*` columns and nothing else. That containment is
 * the primary mitigation for Fast2SMS offering no webhook signature: the worst
 * a forged event can achieve is a wrong delivery status in an operations
 * dashboard. It cannot move the system toward authenticating anybody.
 *
 * ── Duplicates ──────────────────────────────────────────────────────────────
 * Providers retry. `event_fingerprint` is UNIQUE and the insert uses
 * ON CONFLICT DO NOTHING, so a replayed event is a no-op rather than a second
 * state transition.
 *
 * ── Ordering ────────────────────────────────────────────────────────────────
 * Events can arrive out of order. A report is applied only when its
 * provider-reported timestamp is strictly newer than the last one applied, so
 * a late-arriving older event cannot overwrite a newer conclusion.
 */

export type IngestOutcome = {
  accepted: boolean;
  duplicate: boolean;
  applied: boolean;
  matched: boolean;
  authenticated: boolean;
  reason?: string;
};

export async function ingestDeliveryReport(
  report: NormalisedDeliveryReport,
  meta: { sourceIp?: string; rawPayload?: Record<string, unknown> } = {}
): Promise<IngestOutcome> {
  const fingerprint = eventFingerprint(report);
  const authenticated = verifyCorrelationSignature(
    report.correlationId,
    report.correlationSignature
  );

  return withTransaction(
    async (tx) => {
      const db = tx as unknown as ReturnType<typeof getDb>;

      // Match on the provider's request id. The correlation id in udf1 is a
      // cross-check, not the lookup key — a forged report could claim any
      // challenge id, but it cannot change which message the provider sent.
      const [challenge] = await db
        .select({
          id: otpChallenges.id,
          phoneE164: otpChallenges.phoneE164,
          deliveryStatus: otpChallenges.deliveryStatus,
          deliveryUpdatedAt: otpChallenges.deliveryUpdatedAt,
        })
        .from(otpChallenges)
        .where(eq(otpChallenges.providerMessageId, report.providerMessageId))
        .limit(1)
        .for('update');

      // A report whose udf1 names a different challenge than the request id
      // resolves to is either a provider bug or a forgery. Record, never apply.
      const correlationMismatch =
        Boolean(challenge && report.correlationId && report.correlationId !== challenge.id);

      const eventAt = report.eventAt ?? new Date();
      let applied = false;
      let reason: string | undefined;

      if (!challenge) {
        reason = 'unknown_request_id';
      } else if (correlationMismatch) {
        reason = 'correlation_mismatch';
      } else if (challenge.deliveryUpdatedAt && eventAt <= challenge.deliveryUpdatedAt) {
        // Late-arriving older event — the newer conclusion stands.
        reason = 'stale_event';
      } else if (report.outcome === 'unknown') {
        reason = 'unrecognised_status';
      } else {
        applied = true;
      }

      const inserted = await db
        .insert(smsDeliveryReports)
        .values({
          provider: report.provider,
          providerMessageId: report.providerMessageId,
          challengeId: challenge?.id ?? null,
          rawStatus: report.rawStatus.slice(0, 40),
          status: report.outcome === 'delivered' ? 'delivered' : report.outcome === 'failed' ? 'failed' : 'unknown',
          statusDescription: report.statusDescription?.slice(0, 300) ?? null,
          failureReason: report.failureReason?.slice(0, 300) ?? null,
          deliveryAttempt: report.deliveryAttempt ?? null,
          postAttempt: report.postAttempt ?? null,
          eventAt,
          eventFingerprint: fingerprint,
          authenticated,
          applied,
          ignoredReason: reason ?? null,
          sourceIp: meta.sourceIp?.slice(0, 45) ?? null,
          payload: meta.rawPayload ? scrubPayload(meta.rawPayload) : null,
        })
        .onConflictDoNothing({ target: smsDeliveryReports.eventFingerprint })
        .returning({ id: smsDeliveryReports.id });

      if (inserted.length === 0) {
        // Already seen this exact event — a provider retry.
        log().info('sms.dlr_duplicate', {
          provider: report.provider,
          providerMessageId: report.providerMessageId,
          postAttempt: report.postAttempt,
        });
        return {
          accepted: true,
          duplicate: true,
          applied: false,
          matched: Boolean(challenge),
          authenticated,
          reason: 'duplicate_event',
        };
      }

      if (applied && challenge) {
        // Only delivery_* columns are touched. Nothing here can influence
        // whether an OTP verifies.
        await db
          .update(otpChallenges)
          .set({
            deliveryStatus: report.outcome === 'delivered' ? 'delivered' : 'failed',
            deliveredAt: report.outcome === 'delivered' ? eventAt : null,
            deliveryFailedAt: report.outcome === 'failed' ? eventAt : null,
            deliveryFailureReason:
              report.outcome === 'failed'
                ? (report.failureReason ?? report.statusDescription ?? report.rawStatus).slice(0, 200)
                : null,
            deliveryUpdatedAt: eventAt,
          })
          .where(eq(otpChallenges.id, challenge.id));

        log().info('sms.dlr_applied', {
          provider: report.provider,
          providerMessageId: report.providerMessageId,
          outcome: report.outcome,
          phone: maskPhone(challenge.phoneE164),
          authenticated,
        });
      } else {
        log().warn('sms.dlr_not_applied', {
          provider: report.provider,
          providerMessageId: report.providerMessageId,
          reason,
          authenticated,
          sourceIp: meta.sourceIp,
        });
      }

      return {
        accepted: true,
        duplicate: false,
        applied,
        matched: Boolean(challenge),
        authenticated,
        reason,
      };
    },
    { name: 'sms.ingest_dlr' }
  );
}

/**
 * Retires challenges the provider accepted but never reported on.
 *
 * Without this, a row sits in `provider_accepted` forever and the delivery
 * dashboard quietly overstates how many messages actually landed. `unknown`
 * is the honest terminal state: we handed it over, and we never found out.
 */
export async function expireUnreportedDeliveries(
  olderThanMs = 30 * 60_000,
  limit = 500
): Promise<number> {
  const db = getDb();
  const cutoff = new Date(Date.now() - olderThanMs);

  const rows = await db
    .update(otpChallenges)
    .set({ deliveryStatus: 'unknown', deliveryUpdatedAt: new Date() })
    .where(
      and(
        eq(otpChallenges.deliveryStatus, 'provider_accepted'),
        lt(otpChallenges.createdAt, cutoff),
        isNull(otpChallenges.deliveredAt),
        sql`${otpChallenges.id} IN (
          SELECT id FROM ${otpChallenges}
           WHERE delivery_status = 'provider_accepted'
             AND created_at < ${cutoff}
           LIMIT ${limit}
        )`
      )
    )
    .returning({ id: otpChallenges.id });

  if (rows.length > 0) {
    log().info('sms.dlr_window_expired', { retired: rows.length });
  }
  return rows.length;
}

/** Operations view: delivery health over a window. */
export async function deliveryHealthSummary(sinceMs = 24 * 3_600_000) {
  const db = getDb();
  const since = new Date(Date.now() - sinceMs);
  const rows = await db
    .select({
      status: otpChallenges.deliveryStatus,
      count: sql<number>`count(*)::int`,
    })
    .from(otpChallenges)
    .where(sql`${otpChallenges.createdAt} >= ${since}`)
    .groupBy(otpChallenges.deliveryStatus);

  return Object.fromEntries(rows.map((r) => [r.status, Number(r.count)]));
}
