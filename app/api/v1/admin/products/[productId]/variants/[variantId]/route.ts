import { z } from 'zod';
import { route } from '@/core/http/handler';
import { PERMISSIONS } from '@/core/security/rbac';
import { POLICIES } from '@/core/security/rate-limit';
import { deleteVariant, updateVariant } from '@/modules/catalog/product-service';
import { invalidateProduct } from '@/modules/catalog/cache';
import {
  updateVariantSchema,
  variantIdParamSchema,
  type UpdateVariantInput,
} from '@/modules/catalog/validation';

export const runtime = 'nodejs';

type Params = z.infer<typeof variantIdParamSchema>;

export const PATCH = route<UpdateVariantInput, undefined, Params>(
  {
    auth: 'required',
    permission: PERMISSIONS.PRODUCT_WRITE,
    rateLimit: POLICIES.writeApi,
    schemas: { body: updateVariantSchema, params: variantIdParamSchema },
  },
  async ({ body, params, principal }) => {
    const variant = await updateVariant(params.productId, params.variantId, body, principal);
    invalidateProduct();
    return { id: variant.id, sku: variant.sku, version: variant.version };
  }
);

/**
 * Removes a variant.
 *
 * Refused when it is the last active variant of a published product: that
 * would leave a live page nobody can buy from.
 */
export const DELETE = route<undefined, undefined, Params>(
  {
    auth: 'required',
    permission: PERMISSIONS.PRODUCT_WRITE,
    rateLimit: POLICIES.writeApi,
    schemas: { params: variantIdParamSchema },
  },
  async ({ params, principal }) => {
    await deleteVariant(params.productId, params.variantId, principal);
    invalidateProduct();
    return { id: params.variantId, deleted: true };
  }
);
