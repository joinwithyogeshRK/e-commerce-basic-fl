import { z } from 'zod';
import { route } from '@/core/http/handler';
import { AppError } from '@/core/errors/app-error';
import { PERMISSIONS } from '@/core/security/rbac';
import { POLICIES } from '@/core/security/rate-limit';
import { getOrderDetail, serializeOrderDetail } from '@/modules/orders/repository';

export const runtime = 'nodejs';

const paramsSchema = z.object({ orderNumber: z.string().trim().min(4).max(32) });
type Params = z.infer<typeof paramsSchema>;

/**
 * One of the customer's own orders.
 *
 * The user id is part of the lookup predicate, so another customer's order
 * is NOT FOUND rather than forbidden — a 403 would confirm the order number
 * exists, which is exactly what someone enumerating them wants to learn.
 */
export const GET = route<undefined, undefined, Params>(
  {
    auth: 'required',
    permission: PERMISSIONS.ORDER_READ_OWN,
    rateLimit: POLICIES.readApi,
    schemas: { params: paramsSchema },
  },
  async ({ params, principal }) => {
    const order = await getOrderDetail(params.orderNumber, principal!.userId);
    if (!order) throw AppError.notFound('order');
    return { order: serializeOrderDetail(order) };
  }
);
