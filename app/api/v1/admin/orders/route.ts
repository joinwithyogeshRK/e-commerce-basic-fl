import { z } from 'zod';
import { route } from '@/core/http/handler';
import { PERMISSIONS } from '@/core/security/rbac';
import { POLICIES } from '@/core/security/rate-limit';
import { adminListOrders } from '@/modules/orders/repository';
import { toNumericString } from '@/core/money';

export const runtime = 'nodejs';

const querySchema = z.object({
  q: z.string().trim().min(1).max(64).optional(),
  status: z
    .enum([
      'pending', 'confirmed', 'processing', 'partially_shipped',
      'shipped', 'delivered', 'cancelled', 'returned',
    ])
    .optional(),
  paymentStatus: z
    .enum(['unpaid', 'authorized', 'paid', 'partially_refunded', 'refunded', 'failed'])
    .optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});
type Query = z.infer<typeof querySchema>;

/** `ORDER_READ_ANY` — support and admin only; a catalog manager has neither. */
export const GET = route<undefined, Query>(
  {
    auth: 'required',
    permission: PERMISSIONS.ORDER_READ_ANY,
    rateLimit: POLICIES.readApi,
    schemas: { query: querySchema },
  },
  async ({ query }) => {
    const page = await adminListOrders(query);
    return {
      items: page.items.map((o) => ({
        orderNumber: o.orderNumber,
        status: o.status,
        paymentStatus: o.paymentStatus,
        currency: o.currency,
        grandTotal: toNumericString(o.grandTotal),
        itemCount: o.itemCount,
        customerName: o.customerName,
        phone: o.phone,
        placedAt: o.placedAt?.toISOString() ?? null,
        createdAt: o.createdAt.toISOString(),
      })),
      pagination: { page: page.page, pages: page.pages, total: page.total },
    };
  }
);
