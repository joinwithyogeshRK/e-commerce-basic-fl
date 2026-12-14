import { z } from 'zod';
import { route } from '@/core/http/handler';
import { PERMISSIONS } from '@/core/security/rbac';
import { POLICIES } from '@/core/security/rate-limit';
import { deleteProductImage } from '@/modules/catalog/product-service';
import { invalidateProduct } from '@/modules/catalog/cache';
import { uuidSchema } from '@/modules/catalog/validation';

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
