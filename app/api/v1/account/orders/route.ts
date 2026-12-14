import { z } from 'zod';
import { route } from '@/core/http/handler';
import { PERMISSIONS } from '@/core/security/rbac';
import { POLICIES } from '@/core/security/rate-limit';
import { listCustomerOrders, serializeOrderSummary } from '@/modules/orders/repository';

export const runtime = 'nodejs';

const querySchema = z.object({
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
type Query = z.infer<typeof querySchema>;

/**
 * The signed-in customer's own orders.
 *
 * Scoped by `principal.userId`. There is no customer parameter anywhere in
 * the request, so there is nothing to tamper with.
 */
export const GET = route<undefined, Query>(
  {
    auth: 'required',
    permission: PERMISSIONS.ORDER_READ_OWN,
    rateLimit: POLICIES.readApi,
    schemas: { query: querySchema },
  },
  async ({ query, principal }) => {
    const page = await listCustomerOrders(principal!.userId, query.page, query.limit);
    return {
      items: page.items.map(serializeOrderSummary),
      pagination: { page: page.page, pages: page.pages, total: page.total },
    };
  }
);
