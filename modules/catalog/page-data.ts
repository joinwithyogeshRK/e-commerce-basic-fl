import {
  listActiveCollections,
  getCategoryTree,
  listProducts,
  type ProductCard,
} from './repository';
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
  const base = parsed.success ? parsed.data : productListQuerySchema.parse({});
  return { ...base, ...overrides };
}

export type ShopData = {
  products: ProductCard[];
  categories: FilterNode[];
  collections: { slug: string; title: string; productCount: number }[];
  shown: number;
  nextCursor: string | null;
  currency: string;
};

/**
 * Currency used when a page has no products to read one from (an empty
 * listing). INR, matching the schema default and the launch market — a
 * fallback that disagreed with the column default would label an empty page
 * in a currency the store does not sell in.
 */
const DEFAULT_CURRENCY = 'INR';

export async function loadShopData(query: ProductListQuery): Promise<ShopData> {
  const [listing, tree, cols] = await Promise.all([
    listProducts(query),
    getCategoryTree(),
    listActiveCollections(),
  ]);

  return {
    products: listing.items,
    categories: toFilterNodes(tree),
    collections: cols.map((c) => ({
      slug: c.slug,
      title: c.title,
      productCount: Number(c.productCount),
    })),
    shown: listing.items.length,
    nextCursor: listing.nextCursor,
    currency: listing.items[0]?.currency ?? DEFAULT_CURRENCY,
  };
}

/** Search path: same shape, plus how the results were found. */
export async function loadSearchData(
  query: ProductListQuery
): Promise<ShopData & { strategy: string }> {
  const [result, tree, cols] = await Promise.all([
    searchProducts(query),
    getCategoryTree(),
    listActiveCollections(),
  ]);

  return {
    products: result.items,
    categories: toFilterNodes(tree),
    collections: cols.map((c) => ({
      slug: c.slug,
      title: c.title,
      productCount: Number(c.productCount),
    })),
    shown: result.items.length,
    nextCursor: result.nextCursor,
    currency: result.items[0]?.currency ?? DEFAULT_CURRENCY,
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
