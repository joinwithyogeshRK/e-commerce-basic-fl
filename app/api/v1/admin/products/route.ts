import { route } from '@/core/http/handler';
import { PERMISSIONS } from '@/core/security/rbac';
import { POLICIES } from '@/core/security/rate-limit';
import { adminListProducts } from '@/modules/catalog/repository';
import { createProduct } from '@/modules/catalog/product-service';
import { invalidateProduct } from '@/modules/catalog/cache';
import { toNumericString } from '@/core/money';
import {
  adminProductListQuerySchema,
  createProductSchema,
  type AdminProductListQuery,
  type CreateProductInput,
} from '@/modules/catalog/validation';

export const runtime = 'nodejs';

/**
 * Administrative product listing.
 *
 * Unlike the public endpoint this returns drafts and archived rows, which is
 * precisely why it is permission-gated rather than merely authenticated.
 */
export const GET = route<undefined, AdminProductListQuery>(
  {
    auth: 'required',
    permission: PERMISSIONS.PRODUCT_READ_ANY,
    rateLimit: POLICIES.readApi,
    schemas: { query: adminProductListQuerySchema },
  },
  async ({ query }) => {
    const result = await adminListProducts(query);
    return {
      items: result.items.map((p) => ({
        ...p,
        minPrice: p.minPrice === null ? null : toNumericString(p.minPrice),
        maxPrice: p.maxPrice === null ? null : toNumericString(p.maxPrice),
        publishedAt: p.publishedAt?.toISOString() ?? null,
        archivedAt: p.archivedAt?.toISOString() ?? null,
        deletedAt: p.deletedAt?.toISOString() ?? null,
        createdAt: p.createdAt.toISOString(),
        updatedAt: p.updatedAt.toISOString(),
      })),
      pagination: { limit: query.limit, nextCursor: result.nextCursor },
    };
  }
);

/**
 * Creates a product, always as a draft.
 *
 * Idempotent: a retried POST after a network timeout replays the first
 * result rather than creating a second product with a discriminated slug.
 */
export const POST = route<CreateProductInput>(
  {
    auth: 'required',
    permission: PERMISSIONS.PRODUCT_WRITE,
    rateLimit: POLICIES.writeApi,
    idempotency: { scope: 'catalog.product.create' },
    schemas: { body: createProductSchema },
    status: 201,
  },
  async ({ body, principal }) => {
    const product = await createProduct(body, principal);
    invalidateProduct(product.slug);
    return { id: product.id, slug: product.slug, status: product.status, version: product.version };
  }
);
