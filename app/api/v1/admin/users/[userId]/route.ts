import { z } from 'zod';
import { route } from '@/core/http/handler';
import { PERMISSIONS } from '@/core/security/rbac';
import { POLICIES } from '@/core/security/rate-limit';
import { deleteUser, describeDeletion } from '@/modules/identity/user-admin';

export const runtime = 'nodejs';

const paramsSchema = z.object({ userId: z.uuid() });
type Params = z.infer<typeof paramsSchema>;

/**
 * What deleting this account would destroy.
 *
 * A separate read so the confirmation an operator is shown is the database's
 * answer rather than a count assembled on the screen — and so the screen can
 * refuse to offer the button before it knows.
 */
export const GET = route<undefined, undefined, Params>(
  {
    auth: 'required',
    permission: PERMISSIONS.USER_DELETE,
    rateLimit: POLICIES.readApi,
    schemas: { params: paramsSchema },
  },
  async ({ params }) => ({ impact: await describeDeletion(params.userId) })
);

/**
 * Deletes the account and the orders that belong to it.
 *
 * `USER_DELETE` rather than `USER_WRITE_ANY`: suspending somebody is
 * reversible from the same screen and this is not, so it is a grant a role
 * has to be given on purpose. The service refuses to delete the caller or
 * the last super admin — both end with nobody able to reach this API at all.
 */
export const DELETE = route<undefined, undefined, Params>(
  {
    auth: 'required',
    permission: PERMISSIONS.USER_DELETE,
    rateLimit: POLICIES.writeApi,
    schemas: { params: paramsSchema },
  },
  async ({ params, principal }) =>
    deleteUser({ actorUserId: principal!.userId, userId: params.userId })
);
