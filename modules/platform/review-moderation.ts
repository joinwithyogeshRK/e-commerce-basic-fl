import { eq } from 'drizzle-orm';
import { getDb } from '@/core/db/client';
import { AppError } from '@/core/errors/app-error';
import { withTransaction } from '@/core/db/transaction';
import { log } from '@/core/observability/context';
import { recordAudit } from './audit-service';
import { reviews } from './schema';

/**
 * Publishing and rejecting customer reviews.
 *
 * The storefront only ever reads `status = 'published'`, so this is the gate
 * between what a customer wrote and what the shop says about itself. Two
 * consequences shape it:
 *
 *   - Every decision is audited, inside the transaction that makes it. A
 *     review wall is a claim about what buyers think, and "who approved this"
 *     has to be answerable.
 *   - Nothing here can create or edit a review's text. Moderation decides
 *     whether words are shown, never what they say — a shop that can edit its
 *     own reviews does not have reviews.
 */

export type ModerationDecision = 'published' | 'rejected' | 'pending';

export async function moderateReview(params: {
  reviewId: string;
  decision: ModerationDecision;
  actorUserId: string;
}): Promise<{ id: string; status: ModerationDecision }> {
  return withTransaction(async (tx) => {
    const [review] = await tx.select().from(reviews).where(eq(reviews.id, params.reviewId)).limit(1);
    if (!review) throw AppError.notFound('Review');

    if (review.status === params.decision) {
      return { id: review.id, status: params.decision };
    }

    await tx
      .update(reviews)
      .set({ status: params.decision, updatedAt: new Date() })
      .where(eq(reviews.id, params.reviewId));

    await recordAudit(
      {
        action: `review.${params.decision}`,
        resourceType: 'review',
        resourceId: review.id,
        changes: { from: review.status, to: params.decision, rating: review.rating },
        actorUserId: params.actorUserId,
      },
      tx
    );

    log().info('reviews.moderated', { reviewId: review.id, decision: params.decision });
    return { id: review.id, status: params.decision };
  });
}

/** Counts per status, for the queue header. */
export async function pendingReviewCount(): Promise<number> {
  const rows = await getDb()
    .select({ id: reviews.id })
    .from(reviews)
    .where(eq(reviews.status, 'pending'));
  return rows.length;
}
