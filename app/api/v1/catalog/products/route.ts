import { z } from 'zod';
import { route } from '@/core/http/handler';
import { POLICIES } from '@/core/security/rate-limit';
import { listProducts } from '@/modules/catalog/repository';
import { toNumericString } from '@/core/money';

export const runtime = 'nodejs';

const querySchema = z.object({
  limit: z.coerce.number().int().min(1).max(60).default(24),
  cursor: z.string().max(200).optional(),
  brandId: z.string().uuid().optional(),
  sellerId: z.string().uuid().optional(),
});

type Query = z.infer<typeof querySchema>;

/**
 * Public catalogue listing.
 *
 * Read-only, anonymous, keyset-paginated. Money is serialised as a decimal
 * string, never a JSON float — `1999.00` survives a round trip, `1999.0` in
 * IEEE-754 may not.
 */
export const GET = route<undefined, Query>(
  { auth: 'optional', rateLimit: POLICIES.readApi, schemas: { query: querySchema } },
  async ({ query }) => {
    const result = await listProducts({
      limit: query.limit,
      cursor: query.cursor ?? null,
      brandId: query.brandId,
      sellerId: query.sellerId,
    });

    return {
      items: result.items.map((p) => ({
        id: p.id,
        slug: p.slug,
        title: p.title,
        brand: p.brandName,
        priceFrom: p.minPrice === null ? null : toNumericString(p.minPrice),
        priceTo: p.maxPrice === null ? null : toNumericString(p.maxPrice),
        currency: p.currency,
        rating: p.ratingCount > 0 ? p.ratingAverageBps / 100 : null,
        ratingCount: p.ratingCount,
      })),
      pagination: {
        limit: query.limit,
        nextCursor: result.nextCursor,
        hasMore: result.hasMore,
      },
    };
  }
);
