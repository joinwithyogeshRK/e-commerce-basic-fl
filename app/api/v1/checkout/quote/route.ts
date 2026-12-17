import { z } from 'zod';
import { route } from '@/core/http/handler';
import { POLICIES } from '@/core/security/rate-limit';
import { quoteCheckout, serializeQuote } from '@/modules/orders/checkout-service';

export const runtime = 'nodejs';

const querySchema = z.object({
  addressId: z.uuid().optional(),
  couponCode: z.string().trim().min(1).max(64).optional(),
});
type Query = z.infer<typeof querySchema>;

/**
 * What checkout would cost right now.
 *
 * Read-only: reserves nothing, changes nothing, promises nothing about the
 * future. Every figure is re-derived from the database; the request carries
 * no prices and no totals, and there are no fields in which to send any.
 *
 * Returns `totals: null` and `checkoutConfigured: false` when shipping and
 * tax policy are not set, rather than zeros a UI could render as "free".
 */
export const GET = route<undefined, Query>(
  {
    auth: 'required',
    rateLimit: POLICIES.readApi,
    schemas: { query: querySchema },
  },
  async ({ query, principal }) =>
    serializeQuote(
      await quoteCheckout(principal!.userId, {
        addressId: query.addressId,
        couponCode: query.couponCode,
      })
    )
);
