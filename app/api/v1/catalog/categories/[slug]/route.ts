import { z } from 'zod';
import { route } from '@/core/http/handler';
import { AppError } from '@/core/errors/app-error';
import { POLICIES } from '@/core/security/rate-limit';
import {
  getCategoryAncestors,
  getCategoryBySlug,
  listProducts,
} from '@/modules/catalog/repository';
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
    const category = await getCategoryBySlug(params.slug);
    if (!category) throw AppError.notFound('category');

    const [products, ancestors] = await Promise.all([
      // The path parameter wins over any `category` in the query string, so a
      // crafted URL cannot make /category/shirts list a different category.
      listProducts({ ...query, category: params.slug }),
      getCategoryAncestors(category.path),
    ]);

    return {
      category: {
        slug: category.slug,
        name: category.name,
        description: category.description,
        imageUrl: category.imageUrl,
        seo: {
          title: category.seoTitle ?? category.name,
          description: category.seoDescription ?? category.description,
        },
      },
      breadcrumbs: ancestors.map((a) => ({ slug: a.slug, name: a.name })),
      items: products.items.map(serializeProductCard),
      pagination: {
        limit: query.limit,
        nextCursor: products.nextCursor,
        hasMore: products.nextCursor !== null,
      },
    };
  }
);
