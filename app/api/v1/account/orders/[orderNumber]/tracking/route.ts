import { z } from 'zod';
import { route } from '@/core/http/handler';
import { AppError } from '@/core/errors/app-error';
import { POLICIES } from '@/core/security/rate-limit';
import { eq, and } from 'drizzle-orm';
import { getDb } from '@/core/db/client';
import { orders } from '@/modules/orders/schema';
import { readFulfillment } from '@/modules/fulfillment/fulfillment-service';

export const runtime = 'nodejs';

const paramsSchema = z.object({ orderNumber: z.string().trim().min(4).max(32) });
type Params = z.infer<typeof paramsSchema>;

/**
 * Where a customer's parcel is.
 *
 * Scoped to the signed-in customer: the order is looked up by number AND by
 * user, so quoting someone else's order number returns a not-found rather
 * than their delivery address.
 *
 * The courier scan feed is gone with the API integration, so what comes back
 * is what an administrator has recorded by hand — a status, an airway bill
 * and a tracking link. That is less than a live feed and it is true, which
 * the previous implementation was not: it reported scans from an account
 * that was never connected.
 */
export const GET = route<undefined, undefined, Params>(
  {
    auth: 'required',
    rateLimit: POLICIES.readApi,
    schemas: { params: paramsSchema },
  },
  async ({ params, principal }) => {
    const [owned] = await getDb()
      .select({ id: orders.id })
      .from(orders)
      .where(
        and(eq(orders.orderNumber, params.orderNumber), eq(orders.userId, principal!.userId))
      )
      .limit(1);

    if (!owned) throw AppError.notFound('order');

    const f = await readFulfillment(params.orderNumber);
    if (!f) throw AppError.notFound('order');

    return {
      status: f.status,
      // Deliberately narrow: a customer gets the tracking number and the
      // link, not our internal notes or the parcel's measurements.
      awbCode: f.shipment?.awbCode ?? null,
      courierName: f.shipment?.courierName ?? null,
      trackingUrl: f.shipment?.trackingUrl ?? null,
      shippedAt: f.shipment?.shippedAt?.toISOString() ?? null,
      deliveredAt: f.shipment?.deliveredAt?.toISOString() ?? null,
      history: f.events.map((e) => ({
        status: e.toStatus,
        note: e.note,
        at: e.at.toISOString(),
      })),
    };
  }
);
