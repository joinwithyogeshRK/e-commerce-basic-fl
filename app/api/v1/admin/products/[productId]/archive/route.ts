import { z } from 'zod';
import { route } from '@/core/http/handler';
import { PERMISSIONS } from '@/core/security/rbac';
import { POLICIES } from '@/core/security/rate-limit';
import { archiveProduct } from '@/modules/catalog/product-service';
import { invalidateProduct } from '@/modules/catalog/cache';
import { productIdParamSchema, publishProductSchema } from '@/modules/catalog/validation';

export const runtime = 'nodejs';

type Params = z.infer<typeof productIdParamSchema>;
type Body = z.infer<typeof publishProductSchema>;

/** Archives a product. It leaves the storefront but keeps its row, so existing orders still resolve to a real title and price. */
export const POST = route<Body, undefined, Params>(
  {
    auth: 'required',
    permission: PERMISSIONS.PRODUCT_ARCHIVE,
    rateLimit: POLICIES.writeApi,
    schemas: { body: publishProductSchema, params: productIdParamSchema },
  },
  async ({ body, params, principal }) => {
    const product = await archiveProduct(params.productId, body.version, principal);
    invalidateProduct(product.slug);
    return { id: product.id, slug: product.slug, status: product.status, version: product.version };
  }
);
