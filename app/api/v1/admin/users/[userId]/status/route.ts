import { z } from 'zod';
import { route } from '@/core/http/handler';
import { PERMISSIONS } from '@/core/security/rbac';
import { POLICIES } from '@/core/security/rate-limit';
import { setUserStatus } from '@/modules/identity/user-admin';

export const runtime = 'nodejs';

const paramsSchema = z.object({ userId: z.uuid() });
const bodySchema = z.object({
  status: z.enum(['active', 'suspended']),
  reason: z.string().trim().max(500).optional(),
});
type Params = z.infer<typeof paramsSchema>;
type Body = z.infer<typeof bodySchema>;

/** Suspends or reinstates an account. Suspension also kills live sessions. */
export const POST = route<Body, undefined, Params>(
  {
    auth: 'required',
    permission: PERMISSIONS.USER_WRITE_ANY,
    rateLimit: POLICIES.writeApi,
    schemas: { body: bodySchema, params: paramsSchema },
  },
  async ({ body, params, principal }) =>
    setUserStatus({
      actorUserId: principal!.userId,
      userId: params.userId,
      status: body.status,
      reason: body.reason,
    })
);
