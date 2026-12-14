import { z } from 'zod';
import { route } from '@/core/http/handler';
import { PERMISSIONS } from '@/core/security/rbac';
import { POLICIES } from '@/core/security/rate-limit';
import { ensureDefaultVariant } from '@/modules/catalog/product-service';
import { invalidateProduct } from '@/modules/catalog/cache';
import { defaultVariantSchema, productIdParamSchema } from '@/modules/catalog/validation';

export const runtime = 'nodejs';

type Params = z.infer<typeof productIdParamSchema>;
type Body = z.infer<typeof defaultVariantSchema>;

/**
 * Gives a product with nothing to choose its single purchasable variant.
 *
 * Idempotent by construction rather than by Idempotency-Key: the service
 * returns the existing variant when one is already present, so a retry is
 * indistinguishable from the first call and can never create a second
 * default. The response says which happened.
 */
export const POST = route<Body, undefined, Params>(
  {
    auth: 'required',
    permission: PERMISSIONS.PRODUCT_WRITE,
    rateLimit: POLICIES.writeApi,
    schemas: { body: defaultVariantSchema, params: productIdParamSchema },
  },
  async ({ body, params, principal }) => {
    const { variant, created } = await ensureDefaultVariant(params.productId, body, principal);
    if (created) invalidateProduct();
    return { id: variant.id, sku: variant.sku, created };
  }
);
