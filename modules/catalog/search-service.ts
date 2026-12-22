import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { getDb, type Executor } from '@/core/db/client';
import { products } from './schema';
import { listProducts, type ProductCard, type ProductListResult } from './repository';
import type { ProductListQuery } from './validation';

/**
 * Catalogue search.
 *
 * Postgres only — no Elasticsearch, no Algolia. At this catalogue's size the
 * GIN index answers a query in single-digit milliseconds, and an external
 * search service would add a second datastore to keep in sync, a new failure
 * mode and a monthly bill for a problem the database already solves. The
 * decision is recorded in docs/ARCHITECTURE.md §19 with the signals that
 * would justify revisiting it.
 *
 * Two passes, in order:
 *
 *  1. Full text (`websearch_to_tsquery` on the `english` config). Handles
 *     phrases, negation and plurals, and ranks by field weight.
 *  2. Trigram similarity on the title, only when the first pass returns
 *     nothing. This is the typo path: "linnen shrit" has no lexeme in common
 *     with "Linen Shirt" and full text cannot match it at any rank.
 *
 * The fallback is second, not blended, because similarity scores and ts_rank
 * are not comparable — merging them produces an order that means nothing.
 */

const TRIGRAM_THRESHOLD = 0.3;

export type SearchResult = ProductListResult & {
  /** How the returned items were found; drives "showing results for…" copy. */
  strategy: 'full_text' | 'fuzzy' | 'none';
};

export async function searchProducts(
  query: ProductListQuery,
  exec: Executor = getDb()
): Promise<SearchResult> {
  if (!query.q) {
    const result = await listProducts(query, exec);
    return { ...result, strategy: 'none' };
  }

  const primary = await listProducts(query, exec);
  if (primary.items.length > 0) return { ...primary, strategy: 'full_text' };

  // Only the first page falls back. Paging deeper into an empty full-text
  // result has no meaningful cursor, and re-running the fuzzy pass per page
  // would re-rank rows the caller has already seen.
  if (query.cursor) return { ...primary, strategy: 'none' };

  const fuzzy = await fuzzySearch(query.q, query.limit, exec);
  return {
    items: fuzzy,
    nextCursor: null,
    strategy: fuzzy.length > 0 ? 'fuzzy' : 'none',
  };
}

/**
 * Trigram similarity over product titles.
 *
 * `%` uses the GIN trigram index; `similarity()` in the ORDER BY does not,
 * but it only ranks the already-narrowed candidate set.
 */
/** The JSON shape the aggregate above produces; money as numeric text. */
type RawFuzzyVariant = {
  id: string;
  sku: string;
  price: string;
  compareAtPrice: string | null;
  currency: string;
  options: Record<string, string> | null;
  isActive: boolean;
};

async function fuzzySearch(
  term: string,
  limit: number,
  exec: Executor
): Promise<ProductCard[]> {
  const d = exec as ReturnType<typeof getDb>;

  const rows = await d.execute(sql`
    select
      p.id, p.slug, p.title, p.short_description as "shortDescription",
      p.product_type as "productType", p.min_price as "minPrice",
      p.max_price as "maxPrice", p.currency, p.on_sale as "onSale",
      p.created_at as "createdAt",
      (select i.url from product_images i where i.product_id = p.id
        order by i.is_primary desc, i.position asc, i.id asc limit 1) as "primaryImageUrl",
      (select i.alt from product_images i where i.product_id = p.id
        order by i.is_primary desc, i.position asc, i.id asc limit 1) as "primaryImageAlt",
      (select min(v.compare_at_price) from product_variants v
        where v.product_id = p.id and v.is_active = true and v.deleted_at is null
          and v.compare_at_price is not null) as "compareAtPrice",
      (select coalesce(json_agg(json_build_object(
          'id', v.id, 'sku', v.sku, 'price', v.price,
          'compareAtPrice', v.compare_at_price, 'currency', v.currency,
          'options', v.options, 'isActive', v.is_active
        ) order by v.position asc, v.id asc), '[]'::json)
       from product_variants v
       where v.product_id = p.id and v.is_active = true and v.deleted_at is null) as "variants",
      similarity(p.title, ${term}) as score
    from products p
    where p.status = 'active' and p.deleted_at is null
      and similarity(p.title, ${term}) > ${TRIGRAM_THRESHOLD}
    order by score desc, p.id asc
    limit ${limit}
  `);

  const list = (Array.isArray(rows) ? rows : (rows as { rows: unknown[] }).rows) ?? [];

  return (list as Record<string, unknown>[]).map((r) => ({
    id: r.id as string,
    slug: r.slug as string,
    title: r.title as string,
    shortDescription: (r.shortDescription as string | null) ?? null,
    productType: r.productType as string,
    minPrice: r.minPrice == null ? null : (Math.round(Number(r.minPrice) * 100) as ProductCard['minPrice']),
    maxPrice: r.maxPrice == null ? null : (Math.round(Number(r.maxPrice) * 100) as ProductCard['maxPrice']),
    compareAtPrice:
      r.compareAtPrice == null
        ? null
        : (Math.round(Number(r.compareAtPrice) * 100) as ProductCard['compareAtPrice']),
    currency: r.currency as string,
    onSale: Boolean(r.onSale),
    primaryImageUrl: (r.primaryImageUrl as string | null) ?? null,
    // Search ranks rows by relevance and does not carry the extra imagery;
    // the card falls back to a single still rather than half-swapping.
    secondaryImageUrl: null,
    swatchHexes: [],
    // The chooser, on the other hand, is carried: a fuzzy result is still a
    // product someone may want to buy from the grid, and a card that cannot
    // be added to a bag because the search spelling was approximate would be
    // a strange thing to ship.
    variants: ((r.variants as RawFuzzyVariant[] | null) ?? []).map((v) => ({
      id: v.id,
      sku: v.sku,
      price: Math.round(Number(v.price) * 100),
      compareAtPrice:
        v.compareAtPrice == null ? null : Math.round(Number(v.compareAtPrice) * 100),
      currency: v.currency,
      options: v.options ?? {},
      isActive: v.isActive,
    })),
    primaryImageAlt: (r.primaryImageAlt as string | null) ?? null,
    // The fuzzy fallback ranks by title similarity and carries neither a
    // stock sum nor a sales count. It reports in stock so a near-miss
    // search result is not stamped SOLD OUT on no evidence, and zero units
    // because it is never ordered by sales.
    inStock: true,
    unitsSold: 0,
    createdAt: new Date(r.createdAt as string),
  }));
}

/**
 * Type-ahead suggestions.
 *
 * Titles only, live products only. Deliberately not the same code path as
 * search: a suggestion list must be fast and predictable, and ranking it by
 * relevance makes it jump around as the shopper types.
 *
 * Matches anywhere in the title, not just the start. Product titles here are
 * "Atlas Heavyweight Hoodie" and "Vale Merino Crew" — brand-first — so a
 * prefix match meant typing "hoodie" found nothing at all while the shopper
 * watched an empty list and concluded the shop did not sell one.
 *
 * Prefix matches still come first. Matching anywhere without saying so would
 * put "Merino Beanie" above "Beanie, Ribbed" for the term "beanie", which is
 * the kind of ordering that reads as a broken search even though every row
 * is a hit.
 */
export async function suggestProducts(
  term: string,
  limit = 8,
  exec: Executor = getDb()
): Promise<{ slug: string; title: string }[]> {
  const d = exec as ReturnType<typeof getDb>;
  const trimmed = term.trim();
  if (trimmed.length < 2) return [];

  // `%` and `_` are LIKE wildcards; escaping them keeps a typed "%" a literal
  // percent rather than a match-everything scan.
  const escaped = trimmed.replace(/[\\%_]/g, (c) => `\\${c}`);

  return d
    .select({ slug: products.slug, title: products.title })
    .from(products)
    .where(
      and(
        eq(products.status, 'active'),
        isNull(products.deletedAt),
        sql`${products.title} ilike ${'%' + escaped + '%'} escape '\\'`
      )
    )
    .orderBy(
      // Prefix hits first, then on-sale, then alphabetical — a stable order
      // that does not reshuffle between keystrokes.
      sql`case when ${products.title} ilike ${escaped + '%'} escape '\\' then 0 else 1 end`,
      desc(products.onSale),
      products.title
    )
    .limit(limit);
}
