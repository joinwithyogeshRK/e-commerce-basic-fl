import type { MetadataRoute } from 'next';
import { getDb } from '@/core/db/client';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { categories, collections } from '@/modules/catalog/schema';
import { listPublishedSlugs } from '@/modules/catalog/repository';
import { absoluteUrl } from '@/modules/catalog/seo';

/**
 * Sitemap.
 *
 * Only live, indexable URLs. Drafts and archived products are excluded by
 * `listPublishedSlugs`, which applies the same visibility predicate the
 * storefront does — submitting an unpublished product to a search engine
 * would both leak it and generate a crawl of URLs that return 404.
 *
 * Search and filtered listing URLs are deliberately absent: they are
 * `noindex`, and an infinite space of filter permutations wastes crawl budget.
 */
export const revalidate = 3600;

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const db = getDb();

  const [products, cats, cols] = await Promise.all([
    listPublishedSlugs(),
    db
      .select({ slug: categories.slug, updatedAt: categories.updatedAt })
      .from(categories)
      .where(and(eq(categories.isActive, true), isNull(categories.deletedAt)))
      .orderBy(asc(categories.path)),
    db
      .select({ slug: collections.slug, updatedAt: collections.updatedAt })
      .from(collections)
      .where(and(eq(collections.isActive, true), isNull(collections.deletedAt))),
  ]);

  const staticRoutes: MetadataRoute.Sitemap = [
    { url: absoluteUrl('/'), changeFrequency: 'daily', priority: 1 },
    { url: absoluteUrl('/shop'), changeFrequency: 'daily', priority: 0.9 },
    { url: absoluteUrl('/new-arrivals'), changeFrequency: 'daily', priority: 0.8 },
    { url: absoluteUrl('/sale'), changeFrequency: 'daily', priority: 0.8 },
    { url: absoluteUrl('/collections'), changeFrequency: 'weekly', priority: 0.7 },
    { url: absoluteUrl('/about'), changeFrequency: 'monthly', priority: 0.4 },
    { url: absoluteUrl('/contact'), changeFrequency: 'monthly', priority: 0.4 },
  ];

  return [
    ...staticRoutes,
    ...cats.map((c) => ({
      url: absoluteUrl(`/category/${c.slug}`),
      lastModified: c.updatedAt,
      changeFrequency: 'weekly' as const,
      priority: 0.7,
    })),
    ...cols.map((c) => ({
      url: absoluteUrl(`/collections/${c.slug}`),
      lastModified: c.updatedAt,
      changeFrequency: 'weekly' as const,
      priority: 0.6,
    })),
    ...products.map((p) => ({
      url: absoluteUrl(`/product/${p.slug}`),
      lastModified: p.updatedAt,
      changeFrequency: 'weekly' as const,
      priority: 0.8,
    })),
  ];
}
