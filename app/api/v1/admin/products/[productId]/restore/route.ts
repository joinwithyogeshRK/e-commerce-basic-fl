import { z } from 'zod';
import { route } from '@/core/http/handler';
import { PERMISSIONS } from '@/core/security/rbac';
import { POLICIES } from '@/core/security/rate-limit';
import { restoreProduct } from '@/modules/catalog/product-service';
import { invalidateProduct } from '@/modules/catalog/cache';
import { productIdParamSchema } from '@/modules/catalog/validation';

export const runtime = 'nodejs';

type Params = z.infer<typeof productIdParamSchema>;

/**
 * Brings a deleted product back, archived.
 *
 * No `version` in the body, unlike publish and archive: those guard against
 * two administrators editing one live product at once, and a deleted product
 * is not one anybody is editing. Requiring a version here would mean reading
 * the row only to send it straight back.
 */
export const POST = route<undefined, undefined, Params>(
  {
    auth: 'required',
    permission: PERMISSIONS.PRODUCT_WRITE,
    rateLimit: POLICIES.writeApi,
    schemas: { params: productIdParamSchema },
  },
  async ({ params, principal }) => {
    const product = await restoreProduct(params.productId, principal);
    invalidateProduct(product.slug);
    return { id: product.id, status: product.status, deletedAt: product.deletedAt };
  }
);
