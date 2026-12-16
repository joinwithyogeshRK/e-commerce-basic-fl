import { z } from 'zod';
import { route } from '@/core/http/handler';
import { PERMISSIONS } from '@/core/security/rbac';
import { POLICIES } from '@/core/security/rate-limit';
import { moderateReview } from '@/modules/platform/review-moderation';

export const runtime = 'nodejs';

const paramsSchema = z.object({ reviewId: z.uuid() });
const bodySchema = z.object({ decision: z.enum(['published', 'rejected', 'pending']) });
type Params = z.infer<typeof paramsSchema>;
type Body = z.infer<typeof bodySchema>;

/**
 * Publishes or rejects one review.
 *
 * There is deliberately no field here for the review's text: moderation
 * decides whether words are shown, never what they say.
 */
export const POST = route<Body, undefined, Params>(
  {
    auth: 'required',
    permission: PERMISSIONS.REVIEW_MODERATE,
    rateLimit: POLICIES.writeApi,
    schemas: { body: bodySchema, params: paramsSchema },
  },
  async ({ body, params, principal }) =>
    moderateReview({
      reviewId: params.reviewId,
      decision: body.decision,
      actorUserId: principal!.userId,
    })
);
