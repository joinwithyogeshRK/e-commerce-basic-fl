import { z } from 'zod';
import { route } from '@/core/http/handler';
import { PERMISSIONS } from '@/core/security/rbac';
import { POLICIES } from '@/core/security/rate-limit';
import { bookShipment, requestPickup } from '@/modules/shipping/shipping-service';

export const runtime = 'nodejs';

const paramsSchema = z.object({ orderNumber: z.string().trim().min(4).max(32) });
const bodySchema = z.object({
  action: z.enum(['book', 'pickup']).default('book'),
  courierCompanyId: z.number().int().positive().optional(),
});
type Params = z.infer<typeof paramsSchema>;
type Body = z.infer<typeof bodySchema>;

/**
 * Hands an order to the courier, or asks for collection.
 *
 * Requires `ORDER_WRITE_ANY`. The service refuses an unpaid order and is
 * idempotent per order — a second `book` returns the existing shipment
 * instead of putting a second parcel on a van.
 */
export const POST = route<Body, undefined, Params>(
  {
    auth: 'required',
    permission: PERMISSIONS.ORDER_WRITE_ANY,
    rateLimit: POLICIES.writeApi,
    schemas: { body: bodySchema, params: paramsSchema },
  },
  async ({ body, params, principal }) => {
    if (body.action === 'pickup') {
      return requestPickup({ orderNumber: params.orderNumber, actorUserId: principal!.userId });
    }
    return bookShipment({
      orderNumber: params.orderNumber,
      actorUserId: principal!.userId,
      courierCompanyId: body.courierCompanyId,
    });
  }
);
