import { revalidateTag, unstable_cache } from 'next/cache';

/**
 * Caching policy.
 *
 * The rule that matters: anything that authorises a purchase is never served
 * from cache. Availability, carts, orders and sessions are always read from
 * the primary. Everything cached here is presentational and is invalidated by
 * tag when the underlying row changes.
 *
 *   Cacheable (tagged, revalidated on write)
 *     - product detail, category and brand pages
 *     - navigation trees
 *   Never cached
 *     - inventory availability used at checkout  (stale = oversell)
 *     - cart, order, session, any per-user data  (stale = data leak)
 *
 * A cached product page MAY show a stale "in stock" badge; checkout re-checks
 * against the database inside a transaction, so the badge can never authorise
 * anything. That separation is what makes caching safe here.
 */

export const CACHE_TAGS = {
  product: (id: string) => `product:${id}`,
  productList: 'product:list',
  category: (slug: string) => `category:${slug}`,
  categoryTree: 'category:tree',
  brand: (slug: string) => `brand:${slug}`,
} as const;

export const TTL = {
  /** Catalog reads: short enough that a missed invalidation self-heals. */
  catalog: 300,
  /** Navigation changes rarely. */
  navigation: 900,
} as const;

export function cached<TArgs extends unknown[], TResult>(
  fn: (...args: TArgs) => Promise<TResult>,
  keyParts: string[],
  options: { tags: string[]; revalidate: number }
) {
  return unstable_cache(fn, keyParts, {
    tags: options.tags,
    revalidate: options.revalidate,
  });
}

/** Called by catalog writes. Missing one degrades to a stale read for `TTL`,
 *  never to an incorrect purchase. */
export function invalidateProduct(productId: string) {
  revalidateTag(CACHE_TAGS.product(productId));
  revalidateTag(CACHE_TAGS.productList);
}

export function invalidateCategoryTree() {
  revalidateTag(CACHE_TAGS.categoryTree);
}
