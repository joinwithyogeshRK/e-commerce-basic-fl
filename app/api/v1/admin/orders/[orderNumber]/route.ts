import { z } from 'zod';
import { route } from '@/core/http/handler';
import { AppError } from '@/core/errors/app-error';
import { PERMISSIONS } from '@/core/security/rbac';
import { POLICIES } from '@/core/security/rate-limit';
import {
  getOrderDetail,
  getOrderReservationInfo,
  serializeOrderDetail,
} from '@/modules/orders/repository';

export const runtime = 'nodejs';

const paramsSchema = z.object({ orderNumber: z.string().trim().min(4).max(32) });
type Params = z.infer<typeof paramsSchema>;

/** Any order, plus its reservation state. Requires `ORDER_READ_ANY`. */
export const GET = route<undefined, undefined, Params>(
  {
    auth: 'required',
    permission: PERMISSIONS.ORDER_READ_ANY,
    rateLimit: POLICIES.readApi,
    schemas: { params: paramsSchema },
  },
  async ({ params }) => {
    // `null` owner is permitted here ONLY because the wrapper has already
    // asserted ORDER_READ_ANY above.
    const order = await getOrderDetail(params.orderNumber, null);
    if (!order) throw AppError.notFound('order');

    return {
      order: serializeOrderDetail(order),
      reservation: await getOrderReservationInfo(params.orderNumber),
    };
  }
);
