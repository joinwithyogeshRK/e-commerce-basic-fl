import { z } from 'zod';
import { route } from '@/core/http/handler';
import { AppError } from '@/core/errors/app-error';
import { PERMISSIONS } from '@/core/security/rbac';
import { POLICIES } from '@/core/security/rate-limit';
import { getDb } from '@/core/db/client';
import { eq } from 'drizzle-orm';
import { orders } from '@/modules/orders/schema';
import { advanceOrderStatus, cancelOrder } from '@/modules/orders/order-service';

export const runtime = 'nodejs';

const paramsSchema = z.object({ orderNumber: z.string().trim().min(4).max(32) });

/**
 * Fulfilment transitions only.
 *
 * `confirmed` and every payment status are absent from this enum. An order
 * becomes paid through `confirmOrderPayment`, which only a verified payment
 * event may call — no member of staff can mark an unpaid order as paid by
 * choosing a value here, which is the whole point of excluding it.
 */
const bodySchema = z.object({
  toStatus: z.enum(['processing', 'shipped', 'delivered', 'cancelled']),
  note: z.string().trim().min(3, 'Record why this changed.').max(500),
});

type Params = z.infer<typeof paramsSchema>;
type Body = z.infer<typeof bodySchema>;

export const POST = route<Body, undefined, Params>(
  {
    auth: 'required',
    permission: PERMISSIONS.ORDER_WRITE_ANY,
    rateLimit: POLICIES.writeApi,
    schemas: { body: bodySchema, params: paramsSchema },
  },
  async ({ body, params, principal }) => {
    const [order] = await getDb()
      .select({ id: orders.id })
      .from(orders)
      .where(eq(orders.orderNumber, params.orderNumber))
      .limit(1);

    if (!order) throw AppError.notFound('order');

    // Cancellation has its own service because it must also release the
    // stock reservation; a plain status write would strand held units.
    if (body.toStatus === 'cancelled') {
      await cancelOrder(order.id, body.note, principal!.userId);
      return { orderNumber: params.orderNumber, status: 'cancelled' };
    }

    const result = await advanceOrderStatus(
      order.id,
      body.toStatus,
      body.note,
      principal!.userId
    );
    return { orderNumber: params.orderNumber, status: result.status };
  }
);
