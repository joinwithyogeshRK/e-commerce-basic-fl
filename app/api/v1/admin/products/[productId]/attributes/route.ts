import { z } from 'zod';
import { route } from '@/core/http/handler';
import { PERMISSIONS } from '@/core/security/rbac';
import { POLICIES } from '@/core/security/rate-limit';
import { setProductAttributeValues } from '@/modules/catalog/product-service';
import { invalidateProduct } from '@/modules/catalog/cache';
import { productIdParamSchema, setAttributeValuesSchema } from '@/modules/catalog/validation';

export const runtime = 'nodejs';

type Params = z.infer<typeof productIdParamSchema>;
type Body = z.infer<typeof setAttributeValuesSchema>;

/** Replaces the product's attribute values wholesale — PUT semantics. */
export const PUT = route<Body, undefined, Params>(
  {
    auth: 'required',
    permission: PERMISSIONS.PRODUCT_WRITE,
    rateLimit: POLICIES.writeApi,
    schemas: { body: setAttributeValuesSchema, params: productIdParamSchema },
  },
  async ({ body, params, principal }) => {
    await setProductAttributeValues(params.productId, body.values, principal);
    invalidateProduct();
    return { count: body.values.length };
  }
);
