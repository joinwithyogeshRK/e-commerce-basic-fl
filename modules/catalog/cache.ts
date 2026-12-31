import { revalidateTag } from 'next/cache';
import { log } from '@/core/observability/context';

/**
 * Catalogue cache invalidation.
 *
 * NO CATALOGUE READ IS CACHED TODAY. Every storefront page renders
 * dynamically and queries Postgres on each request, so the storefront is
 * always fresh by construction rather than by invalidation.
 *
 * What survives here is the invalidation half: the single place that knows
 * which tags a catalogue change affects, already called from every admin
 * write path. The caching half (`cached()`, TTL constants) was written
 * alongside it and never connected to a single read, so it has been removed
 * rather than left to imply a behaviour the application does not have.
 *
 * Keeping the invalidators is a deliberate, cheap choice: they are correct,
 * they are already wired at 30-plus call sites, and `revalidateTag` against a
 * tag nothing carries is a no-op. When a read is eventually cached — the
 * obvious first candidates are the category tree and the PDP, which are
 * read-heavy and change rarely — it tags itself and these calls start having
 * an effect, with no change to any write path.
 *
 * Do not add caching here to justify this file. Add it when a measurement
 * says a specific read needs it.
 */

export const CACHE_TAGS = {
  /** Any product listing or detail page. */
  products: 'catalog:products',
  product: (slug: string) => `catalog:product:${slug}`,
  categories: 'catalog:categories',
  category: (slug: string) => `catalog:category:${slug}`,
  collections: 'catalog:collections',
  collection: (slug: string) => `catalog:collection:${slug}`,
  facets: 'catalog:facets',
} as const;

/**
 * Invalidates everything a product change can affect.
 *
 * Over-invalidates on purpose: a product edit can change a listing, a
 * category count, a collection and a facet count, and rebuilding a cached
 * list costs far less than serving a wrong price.
 */
export function invalidateProduct(slug?: string | null): void {
  safeRevalidate(CACHE_TAGS.products);
  safeRevalidate(CACHE_TAGS.facets);
  safeRevalidate(CACHE_TAGS.categories);
  safeRevalidate(CACHE_TAGS.collections);
  if (slug) safeRevalidate(CACHE_TAGS.product(slug));
}

export function invalidateCategory(slug?: string | null): void {
  safeRevalidate(CACHE_TAGS.categories);
  safeRevalidate(CACHE_TAGS.products);
  if (slug) safeRevalidate(CACHE_TAGS.category(slug));
}

export function invalidateCollection(slug?: string | null): void {
  safeRevalidate(CACHE_TAGS.collections);
  safeRevalidate(CACHE_TAGS.products);
  if (slug) safeRevalidate(CACHE_TAGS.collection(slug));
}

/**
 * `revalidateTag` throws outside a request/render scope — in a script, a job
 * or a test. Invalidation failing must not roll back a write that already
 * committed, so the error is logged and swallowed.
 */
export function safeRevalidate(tag: string): void {
  try {
    revalidateTag(tag);
  } catch (e) {
    log().debug('cache.revalidate_skipped', { tag, reason: String(e) });
  }
}
