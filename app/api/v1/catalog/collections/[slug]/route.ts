import { z } from 'zod';
import { route } from '@/core/http/handler';
import { AppError } from '@/core/errors/app-error';
import { POLICIES } from '@/core/security/rate-limit';
import { getCollectionBySlug, listProducts } from '@/modules/catalog/repository';
import { serializeProductCard } from '@/modules/catalog/serializers';
import { productListQuerySchema, slugParamSchema } from '@/modules/catalog/validation';

export const runtime = 'nodejs';

type Params = z.infer<typeof slugParamSchema>;
type Query = z.infer<typeof productListQuerySchema>;

export const GET = route<undefined, Query, Params>(
  {
    auth: 'none',
    rateLimit: POLICIES.readApi,
    schemas: { params: slugParamSchema, query: productListQuerySchema },
  },
  async ({ params, query }) => {
    const collection = await getCollectionBySlug(params.slug);
    if (!collection) throw AppError.notFound('collection');

    const products = await listProducts({ ...query, collection: params.slug });

    return {
      collection: {
        slug: collection.slug,
        title: collection.title,
        description: collection.description,
        heroImageUrl: collection.heroImageUrl,
        seo: {
          title: collection.seoTitle ?? collection.title,
          description: collection.seoDescription ?? collection.description,
        },
      },
      items: products.items.map(serializeProductCard),
      pagination: {
        limit: query.limit,
        nextCursor: products.nextCursor,
        hasMore: products.nextCursor !== null,
      },
    };
  }
);
