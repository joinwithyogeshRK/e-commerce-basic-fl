import { z } from 'zod';
import { route } from '@/core/http/handler';
import { PERMISSIONS } from '@/core/security/rbac';
import { POLICIES } from '@/core/security/rate-limit';
import { deleteProductImage, updateProductImage } from '@/modules/catalog/product-service';
import { invalidateProduct } from '@/modules/catalog/cache';
import { updateImageSchema, uuidSchema, type UpdateImageInput } from '@/modules/catalog/validation';

export const runtime = 'nodejs';

const paramsSchema = z.object({ productId: uuidSchema, imageId: uuidSchema });
type Params = z.infer<typeof paramsSchema>;

export const DELETE = route<undefined, undefined, Params>(
  {
    auth: 'required',
    permission: PERMISSIONS.MEDIA_WRITE,
    rateLimit: POLICIES.writeApi,
    schemas: { params: paramsSchema },
  },
  async ({ params, principal }) => {
    await deleteProductImage(params.productId, params.imageId, principal);
    invalidateProduct();
    return { id: params.imageId, deleted: true };
  }
);

/** Renames an image's description, or promotes it to the main photograph. */
export const PATCH = route<UpdateImageInput, undefined, Params>(
  {
    auth: 'required',
    permission: PERMISSIONS.MEDIA_WRITE,
    rateLimit: POLICIES.writeApi,
    schemas: { body: updateImageSchema, params: paramsSchema },
  },
  async ({ body, params, principal }) => {
    const image = await updateProductImage(params.productId, params.imageId, body, principal);
    invalidateProduct();
    return {
      id: image.id,
      alt: image.alt,
      isPrimary: image.isPrimary,
      variantId: image.variantId,
    };
  }
);
