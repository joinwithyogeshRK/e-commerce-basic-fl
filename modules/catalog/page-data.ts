import {
  commonestPrice,
  facetCounts,
  listActiveCollections,
  getCategoryTree,
  listProducts,
  type ProductCard,
} from './repository';
import { readBundleOffer, type BundleOffer } from '@/modules/platform/bundle-offer';
import { unstable_cache } from 'next/cache';
import { CACHE_TAGS } from './cache';
import { searchProducts } from './search-service';
import { productListQuerySchema, type ProductListQuery } from './validation';

/** A category as the filter rail renders it. Owned here, not by a component,
 *  so the storefront can be replaced without touching the data layer. */
export type FilterNode = {
  slug: string;
  name: string;
  productCount: number;
  children?: FilterNode[];
};

/**
 * Server-component data loading for catalogue pages.
 *
 * One place where a Next.js `searchParams` object becomes a validated query.
 * Search params are user input — they arrive from a URL anyone can edit — so
 * they go through the same Zod schema the public API uses rather than being
 * read field by field. An unparseable value falls back to defaults instead of
 * throwing a 500 at someone who mistyped a URL.
 */

export type RawSearchParams = Record<string, string | string[] | undefined>;

export function parseQuery(
  raw: RawSearchParams,
  overrides: Partial<ProductListQuery> = {}
): ProductListQuery {
  const flat: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === 'string') flat[key] = value;
    else if (Array.isArray(value) && value[0] !== undefined) flat[key] = value[0];
  }

  const parsed = productListQuerySchema.safeParse(flat);
  if (parsed.success) return { ...parsed.data, ...overrides };

  /**
   * One bad parameter must not discard the good ones.
   *
   * This used to fall back to `parse({})` on any failure, which threw the
   * whole query away: a link carrying `?category=men&type=top` — where
   * `top` is not one of the four product types — dropped the category too
   * and quietly rendered the entire catalogue. The filter rail still
   * reported a filter, so the page looked filtered and was not.
   *
   * Instead the offending keys are removed and the rest re-parsed. A typo
   * in a shared URL now costs that one filter, which is the smallest honest
   * failure available: the alternative is refusing the page outright, and a
   * 400 for a stale bookmark is worse than a page with one filter missing.
   */
  const offending = new Set(
    parsed.error.issues.map((issue) => String(issue.path[0])).filter(Boolean)
  );
  for (const key of offending) delete flat[key];

  const retry = productListQuerySchema.safeParse(flat);
  const base = retry.success ? retry.data : productListQuerySchema.parse({});
  return { ...base, ...overrides };
}

export type ShopData = {
  products: ProductCard[];
  categories: FilterNode[];
  collections: { slug: string; title: string; productCount: number }[];
  shown: number;
  /** How many products match the filters in total, not just on this page. */
  total: number;
  /** Counts behind the two availability boxes, each drill-down narrowed. */
  stock: { inStock: number; outOfStock: number };
  /** The catalogue's own cheapest and dearest, in minor units. */
  priceBounds: { floor: number; ceiling: number };
  /** The live bundle offer, and a real price to illustrate it with. */
  bundle: { offer: BundleOffer; referencePrice: number } | null;
  nextCursor: string | null;
};

/*
 * A listing-level `currency` used to live here, derived as
 * `items[0]?.currency` — the same take-[0]-and-apply-it-to-the-collection
 * shape as the cart bug. It was removed rather than corrected: no consumer
 * ever read it. `ProductCard` renders each price with that product's own
 * `currency`, which is the only label that can be right for a listing whose
 * rows could in principle differ.
 */

/**
 * The category tree and the collection list, cached.
 *
 * Both are read on every storefront page and change only when somebody edits
 * the catalogue, which is rare and already calls `invalidateCategories` /
 * `invalidateCollections`. Uncached they were two round trips to an
 * out-of-region database on every filter click, which is most of why the shop
 * page took seconds to respond.
 *
 * `cache.ts` asked for exactly this: cache a read when a measurement says it
 * needs it, and tag it so the existing invalidators start having an effect.
 */
export const cachedCategoryTree = unstable_cache(getCategoryTree, ['catalog:category-tree'], {
  tags: [CACHE_TAGS.categories],
  revalidate: 300,
});

export const cachedCollections = unstable_cache(listActiveCollections, ['catalog:collections'], {
  tags: [CACHE_TAGS.collections],
  revalidate: 300,
});

/**
 * The offer, paired with a price to illustrate it.
 *
 * Both or neither: a banner with no price to show cannot describe its own
 * tiers, so an empty catalogue hides it rather than rendering a card
 * reading "₹0 each".
 */
async function loadBundle(): Promise<{ offer: BundleOffer; referencePrice: number } | null> {
  const [offer, reference] = await Promise.all([readBundleOffer(), commonestPrice()]);
  if (!offer || reference === null) return null;
  return { offer, referencePrice: Number(reference) };
}

export async function loadShopData(query: ProductListQuery): Promise<ShopData> {
  const [listing, tree, cols, facets, bundle] = await Promise.all([
    listProducts(query),
    cachedCategoryTree(),
    cachedCollections(),
    // Counts for the filter rail, narrowed by whatever else is selected.
    // Without this the rail showed whole-catalogue totals next to a filtered
    // grid — "Women 10" beside a single men's overshirt — and clicking the
    // 10 returned nothing.
    facetCounts(query),
    loadBundle(),
  ]);

  return {
    products: listing.items,
    bundle,
    categories: toFilterNodes(tree).map((c: FilterNode) => ({
      ...c,
      productCount: facets.categories[c.slug] ?? 0,
    })),
    collections: cols.map((c) => ({
      slug: c.slug,
      title: c.title,
      productCount: facets.collections[c.slug] ?? 0,
    })),
    shown: listing.items.length,
    total: facets.matching,
    stock: facets.stock,
    priceBounds: facets.priceBounds,
    nextCursor: listing.nextCursor,
  };
}

/** Search path: same shape, plus how the results were found. */
export async function loadSearchData(
  query: ProductListQuery
): Promise<ShopData & { strategy: string }> {
  const [result, tree, cols, facets, bundle] = await Promise.all([
    searchProducts(query),
    cachedCategoryTree(),
    cachedCollections(),
    facetCounts(query),
    loadBundle(),
  ]);

  return {
    products: result.items,
    bundle,
    categories: toFilterNodes(tree).map((c: FilterNode) => ({
      ...c,
      productCount: facets.categories[c.slug] ?? 0,
    })),
    collections: cols.map((c) => ({
      slug: c.slug,
      title: c.title,
      productCount: facets.collections[c.slug] ?? 0,
    })),
    stock: facets.stock,
    priceBounds: facets.priceBounds,
    shown: result.items.length,
    // Search narrows by text as well as by filters, and `facetCounts` knows
    // only the filters — so `facets.matching` would count every product in
    // the category regardless of the term, and the grid would read "12 of
    // 70" for a search that genuinely has twelve hits. Until the search
    // itself returns a count, the only number we can stand behind is how
    // many came back.
    total: result.items.length,
    nextCursor: result.nextCursor,
    strategy: result.strategy,
  };
}

type TreeNode = {
  slug: string;
  name: string;
  productCount: number;
  children: TreeNode[];
};

function toFilterNodes(nodes: TreeNode[]): FilterNode[] {
  return nodes.map((n) => ({
    slug: n.slug,
    name: n.name,
    productCount: n.productCount,
    children: n.children.length > 0 ? toFilterNodes(n.children) : undefined,
  }));
}
