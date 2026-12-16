import { z } from 'zod';
import { route } from '@/core/http/handler';
import { PERMISSIONS } from '@/core/security/rbac';
import { POLICIES } from '@/core/security/rate-limit';
import { listUsers } from '@/modules/identity/user-admin';

export const runtime = 'nodejs';

const querySchema = z.object({
  q: z.string().trim().max(120).optional(),
  status: z.enum(['pending_verification', 'active', 'suspended', 'closed']).optional(),
  role: z.string().trim().max(64).optional(),
  page: z.coerce.number().int().min(1).optional(),
});
type Query = z.infer<typeof querySchema>;

/** Requires `USER_READ_ANY`. Phone numbers come back masked. */
export const GET = route<undefined, Query>(
  {
    auth: 'required',
    permission: PERMISSIONS.USER_READ_ANY,
    rateLimit: POLICIES.readApi,
    schemas: { query: querySchema },
  },
  async ({ query }) => listUsers(query)
);
