import { z } from 'zod';
import { route } from '@/core/http/handler';
import { PERMISSIONS } from '@/core/security/rbac';
import { POLICIES } from '@/core/security/rate-limit';
import { addProductImage } from '@/modules/catalog/product-service';
import { invalidateProduct } from '@/modules/catalog/cache';
import {
  createImageSchema,
  productIdParamSchema,
  type CreateImageInput,
} from '@/modules/catalog/validation';

export const runtime = 'nodejs';

type Params = z.infer<typeof productIdParamSchema>;

/**
 * Registers an image reference.
 *
 * This accepts a URL; it does not accept bytes. No storage provider is
 * configured, so there is no upload endpoint — an administrator supplies a
 * URL that is already hosted. The validator restricts it to http(s).
 */
export const POST = route<CreateImageInput, undefined, Params>(
  {
    auth: 'required',
    permission: PERMISSIONS.MEDIA_WRITE,
    rateLimit: POLICIES.writeApi,
    schemas: { body: createImageSchema, params: productIdParamSchema },
    status: 201,
  },
  async ({ body, params, principal }) => {
    const image = await addProductImage(params.productId, body, principal);
    invalidateProduct();
    return { id: image.id, url: image.url, isPrimary: image.isPrimary };
  }
);
