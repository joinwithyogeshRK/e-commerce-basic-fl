import { z } from 'zod';
import { route } from '@/core/http/handler';
import { AppError } from '@/core/errors/app-error';
import { POLICIES } from '@/core/security/rate-limit';
import { getProductBySlug, listRelatedProducts } from '@/modules/catalog/repository';
import { serializeProductCard, serializeProductDetail } from '@/modules/catalog/serializers';
import { slugParamSchema } from '@/modules/catalog/validation';

export const runtime = 'nodejs';

type Params = z.infer<typeof slugParamSchema>;

/**
 * Public product detail.
 *
 * An unpublished product returns 404, not 403: confirming that a draft exists
 * at a guessed slug leaks the upcoming catalogue to anyone who asks.
 */
export const GET = route<undefined, undefined, Params>(
  { auth: 'none', rateLimit: POLICIES.readApi, schemas: { params: slugParamSchema } },
  async ({ params }) => {
    const product = await getProductBySlug(params.slug);
    if (!product) throw AppError.notFound('product');

    const related = await listRelatedProducts(product.id);

    return {
      product: serializeProductDetail(product),
      related: related.map(serializeProductCard),
    };
  }
);
