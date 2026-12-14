import { z } from 'zod';
import { route } from '@/core/http/handler';
import { PERMISSIONS } from '@/core/security/rbac';
import { POLICIES } from '@/core/security/rate-limit';
import { unpublishProduct } from '@/modules/catalog/product-service';
import { invalidateProduct } from '@/modules/catalog/cache';
import { productIdParamSchema, publishProductSchema } from '@/modules/catalog/validation';

export const runtime = 'nodejs';

type Params = z.infer<typeof productIdParamSchema>;
type Body = z.infer<typeof publishProductSchema>;

/** Returns a published product to draft, removing it from the storefront while keeping its original publish date. */
export const POST = route<Body, undefined, Params>(
  {
    auth: 'required',
    permission: PERMISSIONS.PRODUCT_PUBLISH,
    rateLimit: POLICIES.writeApi,
    schemas: { body: publishProductSchema, params: productIdParamSchema },
  },
  async ({ body, params, principal }) => {
    const product = await unpublishProduct(params.productId, body.version, principal);
    invalidateProduct(product.slug);
    return { id: product.id, slug: product.slug, status: product.status, version: product.version };
  }
);
