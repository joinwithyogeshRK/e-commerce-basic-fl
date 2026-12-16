import { z } from 'zod';
import { route } from '@/core/http/handler';
import { POLICIES } from '@/core/security/rate-limit';
import { createPaymentIntent } from '@/modules/payments/payment-service';

export const runtime = 'nodejs';

const bodySchema = z.object({
  orderNumber: z.string().trim().min(4).max(64),
});

type Body = z.infer<typeof bodySchema>;

/**
 * Opens a Razorpay payment for one of the caller's own orders.
 *
 * The amount is read from the order row, never from this request — a client
 * that could name its own figure would be choosing what to pay. Ownership is
 * part of the lookup, so another customer's order number is a 404 rather than
 * a 403, which is the same no-enumeration rule the rest of the API follows.
 *
 * Re-entrant: reloading the payment page returns the existing intent instead
 * of opening a second one at the provider.
 */
export const POST = route<Body>(
  {
    auth: 'required',
    rateLimit: POLICIES.writeApi,
    schemas: { body: bodySchema },
  },
  async ({ body, principal }) =>
    createPaymentIntent({ orderNumber: body.orderNumber, userId: principal!.userId })
);
