import { z } from 'zod';
import { route } from '@/core/http/handler';
import { AppError } from '@/core/errors/app-error';
import { PERMISSIONS } from '@/core/security/rbac';
import { POLICIES } from '@/core/security/rate-limit';
import { getTracking } from '@/modules/shipping/shipping-service';

export const runtime = 'nodejs';

const paramsSchema = z.object({ orderNumber: z.string().trim().min(4).max(32) });
type Params = z.infer<typeof paramsSchema>;

/**
 * Where the customer's parcel is.
 *
 * The user id is part of the lookup, so another customer's order number is
 * NOT FOUND rather than forbidden — the same no-enumeration rule the rest of
 * the account API follows.
 *
 * Reads only what has already been recorded. The courier is not called on a
 * page load: scans arrive by webhook, and a customer refreshing should not be
 * able to drive traffic at the provider.
 */
export const GET = route<undefined, undefined, Params>(
  {
    auth: 'required',
    permission: PERMISSIONS.ORDER_READ_OWN,
    rateLimit: POLICIES.readApi,
    schemas: { params: paramsSchema },
  },
  async ({ params, principal }) => {
    const tracking = await getTracking(params.orderNumber, principal!.userId);
    if (!tracking) throw AppError.notFound('Shipment');
    return tracking;
  }
);
