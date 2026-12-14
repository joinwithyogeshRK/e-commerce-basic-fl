import { z } from 'zod';
import { route } from '@/core/http/handler';
import { PERMISSIONS } from '@/core/security/rbac';
import { POLICIES } from '@/core/security/rate-limit';
import { reorderProductImages } from '@/modules/catalog/product-service';
import { invalidateProduct } from '@/modules/catalog/cache';
import { productIdParamSchema, reorderImagesSchema } from '@/modules/catalog/validation';

export const runtime = 'nodejs';

type Params = z.infer<typeof productIdParamSchema>;
type Body = z.infer<typeof reorderImagesSchema>;

/** Sets gallery order. Every id must already belong to this product. */
export const POST = route<Body, undefined, Params>(
  {
    auth: 'required',
    permission: PERMISSIONS.MEDIA_WRITE,
    rateLimit: POLICIES.writeApi,
    schemas: { body: reorderImagesSchema, params: productIdParamSchema },
  },
  async ({ body, params, principal }) => {
    await reorderProductImages(params.productId, body.order, principal);
    invalidateProduct();
    return { ordered: body.order.length };
  }
);
