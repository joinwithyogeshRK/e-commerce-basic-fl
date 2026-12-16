import { z } from 'zod';
import { route } from '@/core/http/handler';
import { POLICIES } from '@/core/security/rate-limit';
import { quoteDelivery } from '@/modules/shipping/shipping-service';
import { toNumericString } from '@/core/money';

export const runtime = 'nodejs';

const querySchema = z.object({
  postcode: z.string().trim().regex(/^\d{6}$/, 'Enter a 6-digit PIN code'),
  items: z.coerce.number().int().min(1).max(100).default(1),
});
type Query = z.infer<typeof querySchema>;

/**
 * What delivery to this PIN code would cost.
 *
 * Read-only and public: a shopper should be able to check before committing
 * to an account. Every figure comes from a courier quote for a real parcel —
 * an empty list means nobody delivers there, and the UI says exactly that
 * rather than showing a number.
 */
export const GET = route<undefined, Query>(
  {
    auth: 'optional',
    rateLimit: POLICIES.readApi,
    schemas: { query: querySchema },
  },
  async ({ query }) => {
    const options = await quoteDelivery({ postcode: query.postcode, itemCount: query.items });
    return {
      postcode: query.postcode,
      serviceable: options.length > 0,
      options: options.map((o) => ({
        courierName: o.courierName,
        amount: toNumericString(o.amount),
        estimatedDays: o.estimatedDays,
      })),
    };
  }
);
