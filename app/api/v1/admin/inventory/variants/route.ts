import { z } from 'zod';
import { route } from '@/core/http/handler';
import { PERMISSIONS } from '@/core/security/rbac';
import { POLICIES } from '@/core/security/rate-limit';
import { searchVariants } from '@/modules/inventory/repository';

export const runtime = 'nodejs';

const querySchema = z.object({
  q: z.string().trim().min(1).max(80),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

type Query = z.infer<typeof querySchema>;

/** Variant lookup for the stock forms. */
export const GET = route<undefined, Query>(
  {
    auth: 'required',
    permission: PERMISSIONS.INVENTORY_READ,
    rateLimit: POLICIES.readApi,
    schemas: { query: querySchema },
  },
  async ({ query }) => ({ items: await searchVariants(query.q, query.limit) })
);
