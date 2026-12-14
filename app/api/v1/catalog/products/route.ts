import { route } from '@/core/http/handler';
import { POLICIES } from '@/core/security/rate-limit';
import { listProducts } from '@/modules/catalog/repository';
import { serializeProductCard } from '@/modules/catalog/serializers';
import { productListQuerySchema, type ProductListQuery } from '@/modules/catalog/validation';

export const runtime = 'nodejs';

/**
 * Public product listing.
 *
 * Anonymous, read-only, keyset-paginated. The repository scopes every row to
 * `status = 'active' AND deleted_at IS NULL`, so a draft cannot be reached
 * through this endpoint by any combination of filters.
 */
export const GET = route<undefined, ProductListQuery>(
  {
    auth: 'none',
    rateLimit: POLICIES.readApi,
    schemas: { query: productListQuerySchema },
  },
  async ({ query }) => {
    const result = await listProducts(query);
    return {
      items: result.items.map(serializeProductCard),
      pagination: {
        limit: query.limit,
        nextCursor: result.nextCursor,
        hasMore: result.nextCursor !== null,
      },
    };
  }
);
