import { z } from 'zod';
import { route } from '@/core/http/handler';
import { AppError } from '@/core/errors/app-error';
import { PERMISSIONS } from '@/core/security/rbac';
import { POLICIES } from '@/core/security/rate-limit';
import { adminGetProduct } from '@/modules/catalog/repository';
import { deleteProduct, updateProduct } from '@/modules/catalog/product-service';
import { serializeProductDetail } from '@/modules/catalog/serializers';
import { invalidateProduct } from '@/modules/catalog/cache';
import {
  productIdParamSchema,
  updateProductSchema,
  type UpdateProductInput,
} from '@/modules/catalog/validation';

export const runtime = 'nodejs';

type Params = z.infer<typeof productIdParamSchema>;

export const GET = route<undefined, undefined, Params>(
  {
    auth: 'required',
    permission: PERMISSIONS.PRODUCT_READ_ANY,
    rateLimit: POLICIES.readApi,
    schemas: { params: productIdParamSchema },
  },
  async ({ params }) => {
    const product = await adminGetProduct(params.productId);
    if (!product) throw AppError.notFound('product');
    return { product: serializeProductDetail(product) };
  }
);

/**
 * Partial update, guarded by `version`.
 *
 * The client must send the version it read. A stale version means someone
 * else saved in between, and the request is rejected with 409 rather than
 * overwriting their work.
 */
export const PATCH = route<UpdateProductInput, undefined, Params>(
  {
    auth: 'required',
    permission: PERMISSIONS.PRODUCT_WRITE,
    rateLimit: POLICIES.writeApi,
    schemas: { body: updateProductSchema, params: productIdParamSchema },
  },
  async ({ body, params, principal }) => {
    const product = await updateProduct(params.productId, body, principal);
    invalidateProduct(product.slug);
    return { id: product.id, slug: product.slug, version: product.version };
  }
);

/** Soft deletion — the row and its order history survive. */
export const DELETE = route<undefined, undefined, Params>(
  {
    auth: 'required',
    permission: PERMISSIONS.PRODUCT_DELETE,
    rateLimit: POLICIES.writeApi,
    schemas: { params: productIdParamSchema },
  },
  async ({ params, principal }) => {
    const product = await deleteProduct(params.productId, principal);
    invalidateProduct(product?.slug);
    return { id: params.productId, deleted: true };
  }
);
