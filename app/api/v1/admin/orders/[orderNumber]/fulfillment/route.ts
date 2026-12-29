import { z } from 'zod';
import { route } from '@/core/http/handler';
import { AppError } from '@/core/errors/app-error';
import { PERMISSIONS } from '@/core/security/rbac';
import { POLICIES } from '@/core/security/rate-limit';
import {
  readFulfillment,
  saveFulfillmentDetails,
  setFulfillmentStatus,
} from '@/modules/fulfillment/fulfillment-service';
import {
  fulfillmentDetailsSchema,
  fulfillmentStatusChangeSchema,
  type FulfillmentDetailsInput,
  type FulfillmentStatusChangeInput,
} from '@/modules/fulfillment/validation';

export const runtime = 'nodejs';

const paramsSchema = z.object({ orderNumber: z.string().trim().min(4).max(32) });
type Params = z.infer<typeof paramsSchema>;

/**
 * The manual shipment record for one order.
 *
 * `ORDER_WRITE_ANY` throughout: this is operational order data, governed by
 * the same permission as changing an order's status. Reading it needs no
 * more than reading the order it belongs to.
 */

export const GET = route<undefined, undefined, Params>(
  {
    auth: 'required',
    permission: PERMISSIONS.ORDER_READ_ANY,
    rateLimit: POLICIES.readApi,
    schemas: { params: paramsSchema },
  },
  async ({ params }) => {
    const f = await readFulfillment(params.orderNumber);
    if (!f) throw AppError.notFound('order');
    return f;
  }
);

/** Saves what Shiprocket gave back, and the parcel's measurements. */
export const PUT = route<FulfillmentDetailsInput, undefined, Params>(
  {
    auth: 'required',
    permission: PERMISSIONS.ORDER_WRITE_ANY,
    rateLimit: POLICIES.writeApi,
    schemas: { body: fulfillmentDetailsSchema, params: paramsSchema },
  },
  async ({ body, params, principal }) =>
    saveFulfillmentDetails(params.orderNumber, body, principal!)
);

/** Moves the fulfilment status along the ladder. */
export const POST = route<FulfillmentStatusChangeInput, undefined, Params>(
  {
    auth: 'required',
    permission: PERMISSIONS.ORDER_WRITE_ANY,
    rateLimit: POLICIES.writeApi,
    schemas: { body: fulfillmentStatusChangeSchema, params: paramsSchema },
  },
  async ({ body, params, principal }) =>
    setFulfillmentStatus(params.orderNumber, body.toStatus, body.note, principal!)
);
