import { route } from '@/core/http/handler';
import { POLICIES } from '@/core/security/rate-limit';
import { searchProducts } from '@/modules/catalog/search-service';
import { serializeProductCard } from '@/modules/catalog/serializers';
import { productListQuerySchema, type ProductListQuery } from '@/modules/catalog/validation';

export const runtime = 'nodejs';

/**
 * Catalogue search.
 *
 * Rate-limited more tightly than plain reads: a search is the most expensive
 * query the storefront can issue, and it accepts caller-supplied text.
 */
export const GET = route<undefined, ProductListQuery>(
  { auth: 'none', rateLimit: POLICIES.search, schemas: { query: productListQuerySchema } },
  async ({ query }) => {
    const result = await searchProducts(query);
    return {
      query: query.q ?? null,
      // `fuzzy` tells the client to render "showing results for…" rather than
      // implying the shopper's spelling matched exactly.
      strategy: result.strategy,
      items: result.items.map(serializeProductCard),
      pagination: {
        limit: query.limit,
        nextCursor: result.nextCursor,
        hasMore: result.nextCursor !== null,
      },
    };
  }
);
