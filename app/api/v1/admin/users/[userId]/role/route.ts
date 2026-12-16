import { z } from 'zod';
import { route } from '@/core/http/handler';
import { PERMISSIONS } from '@/core/security/rbac';
import { POLICIES } from '@/core/security/rate-limit';
import { setUserRole } from '@/modules/identity/user-admin';

export const runtime = 'nodejs';

const paramsSchema = z.object({ userId: z.uuid() });
const bodySchema = z.object({
  roleKey: z.string().trim().min(2).max(64),
  grant: z.boolean(),
});
type Params = z.infer<typeof paramsSchema>;
type Body = z.infer<typeof bodySchema>;

/**
 * Grants or revokes a role.
 *
 * `USER_WRITE_ANY` gets you here; the service refuses the two moves that make
 * a mistake unrecoverable — changing your own roles, and removing the last
 * super admin — and writes the audit entry inside the same transaction.
 */
export const POST = route<Body, undefined, Params>(
  {
    auth: 'required',
    permission: PERMISSIONS.USER_WRITE_ANY,
    rateLimit: POLICIES.writeApi,
    schemas: { body: bodySchema, params: paramsSchema },
  },
  async ({ body, params, principal }) =>
    setUserRole({
      actorUserId: principal!.userId,
      userId: params.userId,
      roleKey: body.roleKey,
      grant: body.grant,
    })
);
