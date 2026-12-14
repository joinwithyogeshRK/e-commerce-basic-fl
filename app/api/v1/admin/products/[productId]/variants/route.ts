import { z } from 'zod';
import { route } from '@/core/http/handler';
import { PERMISSIONS } from '@/core/security/rbac';
import { POLICIES } from '@/core/security/rate-limit';
import { addVariant } from '@/modules/catalog/product-service';
import { invalidateProduct } from '@/modules/catalog/cache';
import {
  createVariantSchema,
  productIdParamSchema,
  type CreateVariantInput,
} from '@/modules/catalog/validation';

export const runtime = 'nodejs';

type Params = z.infer<typeof productIdParamSchema>;

/** Adds a variant. Product price range and sale flag are recomputed with it. */
export const POST = route<CreateVariantInput, undefined, Params>(
  {
    auth: 'required',
    permission: PERMISSIONS.PRODUCT_WRITE,
    rateLimit: POLICIES.writeApi,
    idempotency: { scope: 'catalog.variant.create' },
    schemas: { body: createVariantSchema, params: productIdParamSchema },
    status: 201,
  },
  async ({ body, params, principal }) => {
    const variant = await addVariant(params.productId, body, principal);
    invalidateProduct();
    return { id: variant?.id, sku: variant?.sku, version: variant?.version };
  }
);
