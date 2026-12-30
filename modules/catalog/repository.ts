import { cache } from 'react';
import { aliasedTable, and, asc, desc, eq, gte, inArray, isNull, lte, or, sql, type SQL } from 'drizzle-orm';
import { getDb, type Executor } from '@/core/db/client';
import { toNumericString, type Minor } from '@/core/money';
import {
  brands,
  categories,
  collectionProducts,
  collections,
  productAttributes,
  productAttributeValues,
  productCategories,
  productImages,
  productVariants,
  products,
} from './schema';
import { inventory } from '@/modules/inventory/schema';
import { orderItems, orders } from '@/modules/orders/schema';
import { decodeCursor, encodeCursor, takePage, type Cursor } from './cursor';
import type { AdminProductListQuery, ProductListQuery } from './validation';

/**
 * Catalogue reads.
 *
 * Every function here is server-only; nothing in this file is importable from
 * a client component and no database handle is ever serialised to the
 * browser. Storefront reads are additionally scoped to live rows — the
 * `liveProduct()` predicate below is the single definition of "a customer may
 * see this", so a draft cannot leak through a listing, a search result, a
 * collection or a sitemap by anyone forgetting a WHERE clause.
 */

const db = () => getDb();

/**
 * The one definition of storefront visibility.
 *
 * Exported so the cart and wishlist apply the identical rule: a product a
 * customer cannot see must also be a product they cannot add.
 */
export const liveProduct = () => and(eq(products.status, 'active'), isNull(products.deletedAt));

export const liveVariant = () =>
  and(eq(productVariants.isActive, true), isNull(productVariants.deletedAt));

/**
 * One buyable variant, as a listing card needs it.
 *
 * Deliberately the same shape as `SelectableVariant` in
 * `modules/catalog/variant-options.ts`, so the card can run the product
 * page's own option engine — `buildOptionDimensions`, `reachableValues`,
 * `resolveVariant` — rather than a second, simpler implementation that would
 * disagree with it at the edges. The card and the product page must offer
 * the same combinations, and the only way to be sure of that is for them to
 * ask the same function.
 *
 * Only active, undeleted variants travel: an inactive one is not purchasable,
 * so offering its colour would let a shopper pick a combination that cannot
 * resolve.
 */
export type CardVariant = {
  id: string;
  sku: string;
  /** Minor units. */
  price: number;
  compareAtPrice: number | null;
  currency: string;
  options: Record<string, string>;
  isActive: boolean;
};

export type ProductCard = {
  id: string;
  slug: string;
  title: string;
  shortDescription: string | null;
  productType: string;
  minPrice: Minor | null;
  maxPrice: Minor | null;
  compareAtPrice: Minor | null;
  currency: string;
  onSale: boolean;
  primaryImageUrl: string | null;
  primaryImageAlt: string | null;
  /** The next photograph, revealed on hover. Null when there is only one. */
  secondaryImageUrl: string | null;
  /** Distinct colour hexes across active variants, for the swatch dots. */
  swatchHexes: string[];
  /**
   * Buyable variants in catalogue order, for the hover chooser.
   *
   * Empty only for a product with no active variants, which the listing
   * filters out anyway — so in practice every card can be bought from
   * without a round trip.
   */
  variants: CardVariant[];
  /** False when every active variant is out of stock. Drives the SOLD OUT flag. */
  inStock: boolean;
  /** Units sold on real orders — the "Best selling" key, and its cursor. */
  unitsSold: number;
  createdAt: Date;
};

const cardColumns = {
  id: products.id,
  slug: products.slug,
  title: products.title,
  shortDescription: products.shortDescription,
  productType: products.productType,
  minPrice: products.minPrice,
  maxPrice: products.maxPrice,
  currency: products.currency,
  onSale: products.onSale,
  createdAt: products.createdAt,
};

/**
 * Primary image, resolved in the same round trip.
 *
 * A lateral subquery rather than a second query per product: N+1 on a 24-item
 * grid is 24 avoidable round trips, and a plain LEFT JOIN on images would
 * multiply rows before the limit is applied.
 */
const primaryImage = sql<string | null>`(
  select i.url from ${productImages} i
  where i.product_id = ${products}.id
  order by i.is_primary desc, i.position asc, i.id asc
  limit 1
)`;

/**
 * The next image after the primary one, for the hover swap.
 *
 * Same lateral-subquery shape, offset by one. Null for a product with a
 * single photograph, and the card then simply does not swap — a hover that
 * flickers to nothing is worse than one that does nothing.
 */
const secondaryImage = sql<string | null>`(
  select i.url from ${productImages} i
  where i.product_id = ${products}.id
  order by i.is_primary desc, i.position asc, i.id asc
  offset 1 limit 1
)`;

/**
 * The colours this product comes in, as hex, in variant order.
 *
 * Read from the variant options rather than a separate table because that is
 * where colour already lives. Distinct, because a colour repeats once per
 * size and a card showing five identical black dots tells the shopper
 * nothing.
 */
const swatchHexes = sql<string[] | null>`(
  select array_agg(distinct v.options->>'colorHex')
  from ${productVariants} v
  where v.product_id = ${products}.id
    and v.is_active = true
    and v.deleted_at is null
    and v.options->>'colorHex' is not null
)`;

/**
 * Every buyable variant of this product, for the hover chooser.
 *
 * ── Why it travels with the card ───────────────────────────────────────────
 * The chooser opens on hover, and hover is not an intent strong enough to
 * justify a request. Fetching on hover across a 24-card grid means 24
 * requests generated by one sweep of the mouse. A lateral subquery alongside
 * the four already here costs a fraction of that.
 *
 * ── Why the whole variant and not just the sizes ───────────────────────────
 * Because a size alone cannot be added to a bag. A hoodie in three colours
 * and five sizes needs the colour too, and the pair has to resolve to one
 * variant id before anything can be bought. Shipping only sizes would mean
 * the card could show a chooser it could not act on.
 *
 * It is bounded by what a garment plausibly has: the largest product in this
 * catalogue carries fifteen variants. If that ever stops being true the cost
 * belongs in a cap with a visible "see all options" link, not in a silent
 * truncation that makes sizes disappear from the card.
 *
 * `position` is the catalogue's own order, which is what puts XS before XL —
 * alphabetical would give L, M, S, XL.
 */
const cardVariants = sql<unknown>`(
  select coalesce(
    json_agg(
      json_build_object(
        'id', v.id,
        'sku', v.sku,
        'price', v.price,
        'compareAtPrice', v.compare_at_price,
        'currency', v.currency,
        'options', v.options,
        'isActive', v.is_active
      ) order by v.position asc, v.id asc
    ),
    '[]'::json
  )
  from ${productVariants} v
  where v.product_id = ${products}.id
    and v.is_active = true
    and v.deleted_at is null
)`;

/**
 * Available to sell, summed across this product's active variants.
 *
 * ── Why the expression is spelled out here ─────────────────────────────────
 * `modules/inventory/availability.ts` defines AVAILABLE = on_hand - reserved
 * - safety_stock, floored at zero, and that is the definition this follows
 * exactly. It is restated as raw SQL rather than imported because it has to
 * run inside a correlated subquery over a different table alias, which the
 * Drizzle column references cannot express. If that definition ever changes,
 * this changes with it — the comment is the link.
 *
 * ── Why a LEFT JOIN and not an inner one ───────────────────────────────────
 * Five active variants in this catalogue have no inventory row at all. An
 * inner join would drop them from the sum, so a product made only of such
 * variants would read as in stock on the strength of having no stock record.
 * COALESCE to zero instead: no record means none available, which is the
 * safe reading and matches what the cart already enforces.
 */
const availableToSell = sql<number>`(
  select coalesce(sum(greatest(i.on_hand - i.reserved - i.safety_stock, 0)), 0)::int
  from ${productVariants} v
  left join ${inventory} i on i.variant_id = v.id
  where v.product_id = ${products}.id
    and v.is_active = true
    and v.deleted_at is null
)`;

/**
 * Units sold, for the "Best selling" sort.
 *
 * Counts lines on orders that reached a real state. `pending` is excluded
 * because an unpaid order is not a sale — counting it would let anyone push
 * a product up the ranking by starting checkouts. `cancelled` is excluded
 * for the obvious reason. `returned` is kept: it was bought, and it is a
 * popularity signal even though the money went back.
 */
const unitsSold = sql<number>`(
  select coalesce(sum(oi.quantity), 0)::int
  from ${orderItems} oi
  join ${orders} o on o.id = oi.order_id
  join ${productVariants} v on v.id = oi.variant_id
  where v.product_id = ${products}.id
    and o.status not in ('pending', 'cancelled')
)`;

const primaryImageAlt = sql<string | null>`(
  select i.alt from ${productImages} i
  where i.product_id = ${products}.id
  order by i.is_primary desc, i.position asc, i.id asc
  limit 1
)`;

/**
 * Lowest compare-at among active variants — the "was" price on a card.
 * Null when nothing is discounted.
 */
const cardCompareAt = sql<string | null>`(
  select min(v.compare_at_price) from ${productVariants} v
  where v.product_id = ${products}.id
    and v.is_active = true and v.deleted_at is null
    and v.compare_at_price is not null
)`;

/**
 * Money arrives from `json_build_object` as the numeric's text form —
 * "1499.00" — because that is how Postgres renders numeric into JSON, and
 * how money must travel. It becomes minor units exactly once, here, and by
 * rounding rather than truncation: `Number("1499.00") * 100` is not reliably
 * an integer in binary floating point, and a price must land on one.
 */
type RawVariant = {
  id: string;
  sku: string;
  price: string;
  compareAtPrice: string | null;
  currency: string;
  options: Record<string, string> | null;
  isActive: boolean;
};

function toCardVariants(raw: unknown): CardVariant[] {
  if (!Array.isArray(raw)) return [];
  return (raw as RawVariant[])
    .filter((v) => v && typeof v.id === 'string')
    .map((v) => ({
      id: v.id,
      sku: v.sku,
      price: Math.round(Number(v.price) * 100),
      compareAtPrice:
        v.compareAtPrice == null ? null : Math.round(Number(v.compareAtPrice) * 100),
      currency: v.currency,
      options: v.options ?? {},
      isActive: v.isActive,
    }));
}

function toCard(row: Record<string, unknown>): ProductCard {
  return {
    id: row.id as string,
    slug: row.slug as string,
    title: row.title as string,
    shortDescription: (row.shortDescription as string | null) ?? null,
    productType: row.productType as string,
    minPrice: (row.minPrice as Minor | null) ?? null,
    maxPrice: (row.maxPrice as Minor | null) ?? null,
    compareAtPrice:
      row.compareAtPrice == null ? null : (Math.round(Number(row.compareAtPrice) * 100) as Minor),
    currency: row.currency as string,
    onSale: Boolean(row.onSale),
    primaryImageUrl: (row.primaryImageUrl as string | null) ?? null,
    primaryImageAlt: (row.primaryImageAlt as string | null) ?? null,
    secondaryImageUrl: (row.secondaryImageUrl as string | null) ?? null,
    swatchHexes: ((row.swatchHexes as string[] | null) ?? []).filter(Boolean),
    variants: toCardVariants(row.variants),
    inStock: Number(row.available ?? 0) > 0,
    unitsSold: Number(row.unitsSold ?? 0),
    createdAt: row.createdAt as Date,
  };
}

/* ------------------------------------------------------------------ *
 *  Product listing
 * ------------------------------------------------------------------ */

export type ProductListResult = {
  items: ProductCard[];
  nextCursor: string | null;
};

/**
 * Builds the keyset predicate for the requested sort order.
 *
 * Each sort pairs its key with `products.id` as a tie-breaker so the ordering
 * is total. Without that, rows sharing a price (very common) have no stable
 * order and pagination can repeat or skip them.
 */
function keysetPredicate(sort: ProductListQuery['sort'], cursor: Cursor | null): SQL | undefined {
  if (!cursor) return undefined;

  switch (sort) {
    case 'price_asc': {
      const k = cursor.k == null ? null : sql`${String(cursor.k)}::numeric`;
      if (k === null) return sql`${products}.id > ${cursor.id}`;
      return or(
        sql`${products.minPrice} > ${k}`,
        and(sql`${products.minPrice} = ${k}`, sql`${products}.id > ${cursor.id}`)
      );
    }
    case 'price_desc': {
      const k = cursor.k == null ? null : sql`${String(cursor.k)}::numeric`;
      if (k === null) return sql`${products}.id > ${cursor.id}`;
      return or(
        sql`${products.minPrice} < ${k}`,
        and(sql`${products.minPrice} = ${k}`, sql`${products}.id > ${cursor.id}`)
      );
    }
    case 'title_asc': {
      const k = cursor.k == null ? null : String(cursor.k);
      if (k === null) return sql`${products}.id > ${cursor.id}`;
      return or(
        sql`${titleKey} > ${k}`,
        and(sql`${titleKey} = ${k}`, sql`${products}.id > ${cursor.id}`)
      );
    }
    case 'title_desc': {
      const k = cursor.k == null ? null : String(cursor.k);
      if (k === null) return sql`${products}.id > ${cursor.id}`;
      return or(
        sql`${titleKey} < ${k}`,
        and(sql`${titleKey} = ${k}`, sql`${products}.id > ${cursor.id}`)
      );
    }
    case 'oldest': {
      const k = cursor.k == null ? null : sql`${String(cursor.k)}::timestamptz`;
      if (k === null) return sql`${products}.id > ${cursor.id}`;
      // Truncated on both sides for the reason spelled out under 'newest'.
      const createdMs = sql`date_trunc('milliseconds', ${products.createdAt})`;
      return or(
        sql`${createdMs} > ${k}`,
        and(sql`${createdMs} = ${k}`, sql`${products}.id > ${cursor.id}`)
      );
    }
    case 'best_selling': {
      /**
       * The sort key is an aggregate, not a column, so the cursor carries
       * the units count and the predicate recomputes it. That is more work
       * per row than a column comparison, and it is the honest cost of
       * paging a derived ranking — the alternative, OFFSET, re-reads and
       * discards every earlier page and shifts under a concurrent order.
       *
       * The tie-break is `created_at` then `id`, matching the ORDER BY
       * exactly. They have to match: a keyset whose predicate disagrees
       * with its ordering drops rows, which is precisely the bug this
       * catalogue already hit once on `newest`.
       */
      const k = cursor.k == null ? null : Number(cursor.k);
      if (k === null || Number.isNaN(k)) return sql`${products}.id > ${cursor.id}`;
      const createdMs = sql`date_trunc('milliseconds', ${products.createdAt})`;
      const tie = cursor.k2 == null ? null : sql`${String(cursor.k2)}::timestamptz`;
      if (tie === null) {
        return or(sql`${unitsSold} < ${k}`, and(sql`${unitsSold} = ${k}`, sql`${products}.id > ${cursor.id}`));
      }
      return or(
        sql`${unitsSold} < ${k}`,
        and(sql`${unitsSold} = ${k}`, sql`${createdMs} < ${tie}`),
        and(sql`${unitsSold} = ${k}`, sql`${createdMs} = ${tie}`, sql`${products}.id > ${cursor.id}`)
      );
    }
    case 'relevance':
      // Relevance is not a stored column, so it has no stable keyset. The
      // search path pages on id within a fixed candidate set instead.
      return sql`${products}.id > ${cursor.id}`;
    case 'newest':
    default: {
      const k = cursor.k == null ? null : sql`${String(cursor.k)}::timestamptz`;
      if (k === null) return sql`${products}.id < ${cursor.id}`;

      /**
       * Both sides are truncated to milliseconds before comparing.
       *
       * Postgres keeps `timestamptz` to the microsecond — 09:09:48.391305 —
       * but the cursor carries `Date.toISOString()`, which stops at
       * milliseconds: 09:09:48.391Z. The driver has already thrown the
       * microseconds away by the time the value reaches us, so the cursor
       * cannot carry them back.
       *
       * Untruncated, that makes BOTH branches false for every row sharing
       * that timestamp: `.391305 < .391` is false, and `.391305 = .391` is
       * false too. The tie-break never runs and the whole group is skipped.
       * With this catalogue — 34 products across two timestamps — page two
       * silently jumped 25 products and page three returned nothing, which
       * read as "the catalogue ends at 16".
       *
       * Truncating the column costs the plain index on `created_at` here.
       * That is the right trade: a fast query that loses two thirds of the
       * catalogue is not a fast query. If this grows, the fix is an index on
       * `date_trunc('milliseconds', created_at)`, not removing the truncation.
       */
      const createdMs = sql`date_trunc('milliseconds', ${products.createdAt})`;
      return or(
        sql`${createdMs} < ${k}`,
        and(sql`${createdMs} = ${k}`, sql`${products}.id < ${cursor.id}`)
      );
    }
  }
}

/**
 * Alphabetical order, case-folded.
 *
 * Without `lower()` Postgres sorts by byte value under the C collation, which
 * puts every capitalised title before every lowercase one — "Zip Hoodie"
 * ahead of "anchor jogger". Folding first is what makes A-Z mean A-Z.
 */
const titleKey = sql`lower(${products.title})`;

function orderBy(sort: ProductListQuery['sort'], hasQuery: boolean): SQL[] {
  switch (sort) {
    case 'price_asc':
      return [asc(products.minPrice), asc(products.id)];
    case 'price_desc':
      return [desc(products.minPrice), asc(products.id)];
    case 'title_asc':
      return [asc(titleKey), asc(products.id)];
    case 'title_desc':
      return [desc(titleKey), asc(products.id)];
    case 'oldest':
      return [asc(products.createdAt), asc(products.id)];
    case 'best_selling':
      // Ties — and with one real order nearly everything ties at zero —
      // fall back to newest, so the grid still has a deliberate order
      // rather than whatever the planner returns.
      return [desc(unitsSold), desc(products.createdAt), asc(products.id)];
    case 'relevance':
      return hasQuery
        ? [desc(sql`ts_rank(${products.searchVector}, websearch_to_tsquery('english', ${''}))`), asc(products.id)]
        : [desc(products.createdAt), desc(products.id)];
    case 'newest':
    default:
      return [desc(products.createdAt), desc(products.id)];
  }
}

function cursorKeyFor(sort: ProductListQuery['sort'], card: ProductCard): string | number | null {
  switch (sort) {
    case 'price_asc':
    case 'price_desc':
      return card.minPrice == null ? null : toNumericString(card.minPrice);
    case 'title_asc':
    case 'title_desc':
      return card.title.toLowerCase();
    case 'oldest':
      return card.createdAt.toISOString();
    case 'best_selling':
      return card.unitsSold;
    case 'relevance':
      return null;
    case 'newest':
    default:
      return card.createdAt.toISOString();
  }
}

/**
 * Resolves a category slug to the subtree it covers.
 *
 * Browsing "Men" must show everything beneath it, so the filter matches the
 * category and every descendant via a prefix scan on the materialised `path`
 * — one indexed range read instead of a recursive CTE per request.
 */
/**
 * Every live category id at or beneath `slug`.
 *
 * One round trip, and memoised for the length of a render.
 *
 * It used to be two queries — find the root, then scan by its path prefix —
 * and a filtered shop page calls it three times: once to list, and once more
 * for each facet pass that keeps the category filter. Six round trips to an
 * out-of-region database for an answer that cannot change between them. A
 * self-join gets it in one, and `cache()` means the second and third callers
 * in the same render get the first one's promise.
 */
const categorySubtreeIds = cache(
  async (slug: string, exec: Executor): Promise<string[]> => {
    const d = exec as ReturnType<typeof getDb>;
    const root = aliasedTable(categories, 'root');

    const rows = await d
      .select({ id: categories.id })
      .from(categories)
      .innerJoin(
        root,
        and(
          eq(root.slug, slug),
          eq(root.isActive, true),
          isNull(root.deletedAt),
          or(eq(categories.id, root.id), sql`${categories.path} like ${root.path} || '/%'`)
        )!
      )
      .where(and(eq(categories.isActive, true), isNull(categories.deletedAt)));

    return rows.map((r) => r.id);
  }
);

/** A filter that can be left out when counting what choosing it would give. */
type OmittedFilter = 'category' | 'collection' | 'onSale' | 'availability';

/**
 * The WHERE clauses for a storefront product query.
 *
 * Extracted so the listing and the facet counts beside it are built from the
 * same predicates. They used to be built separately — the listing filtered
 * and the counts did not — and the sidebar advertised "Women 10" next to a
 * grid showing one men's overshirt. A count that disagrees with the result of
 * clicking it is worse than no count at all.
 *
 * `omit` leaves one filter out, which is what facet counts need: the number
 * beside "Women" should answer "how many would I get if I switched to
 * Women", so it must ignore the category currently selected while still
 * honouring every other active filter.
 *
 * Returns `null` when the query cannot match anything — an unknown category
 * slug — so callers can skip the round trip entirely.
 */
async function productFilters(
  query: ProductListQuery,
  exec: Executor,
  omit?: OmittedFilter
): Promise<SQL[] | null> {
  const d = exec as ReturnType<typeof getDb>;
  const where: SQL[] = [liveProduct()!];

  if (query.type) where.push(eq(products.productType, query.type)!);
  if (query.onSale && omit !== 'onSale') where.push(eq(products.onSale, true)!);

  if (query.minPrice) where.push(gte(products.minPrice, sql`${query.minPrice}::numeric`)!);
  if (query.maxPrice) where.push(lte(products.minPrice, sql`${query.maxPrice}::numeric`)!);

  /**
   * Stock. Both boxes ticked is the same as neither — "in stock or out of
   * stock" is every product — so only a single-sided choice narrows.
   */
  const stock = query.availability ?? [];
  if (omit !== 'availability' && stock.length === 1) {
    where.push(stock[0] === 'in_stock' ? sql`${availableToSell} > 0` : sql`${availableToSell} = 0`);
  }

  if (query.category && omit !== 'category') {
    const ids = await categorySubtreeIds(query.category, d);
    if (ids.length === 0) return null;
    where.push(
      sql`exists (select 1 from ${productCategories} pc
                  where pc.product_id = ${products}.id
                    and pc.category_id in ${ids})`
    );
  }

  if (query.collection && omit !== 'collection') {
    where.push(
      sql`exists (select 1 from ${collectionProducts} cp
                  join ${collections} c on c.id = cp.collection_id
                  where cp.product_id = ${products}.id
                    and c.slug = ${query.collection}
                    and c.is_active = true
                    and c.deleted_at is null)`
    );
  }

  // Attribute filters are conjunctive: "cotton AND slim fit" must narrow,
  // not widen. One EXISTS per requested value expresses that directly.
  for (const valueId of query.attributeValues ?? []) {
    where.push(
      sql`exists (select 1 from ${productAttributeValues} pav
                  where pav.product_id = ${products}.id and pav.id = ${valueId})`
    );
  }

  if (query.q) {
    where.push(sql`${products.searchVector} @@ websearch_to_tsquery('english', ${query.q})`);
  }

  return where;
}

export type FacetCounts = {
  /** Keyed by top-level category slug. */
  categories: Record<string, number>;
  /** Keyed by collection slug. */
  collections: Record<string, number>;
  /** How many of the current results are on sale. */
  onSale: number;
  /**
   * How many products match the current filters in total.
   *
   * Not the length of the returned page — the listing is keyset-paginated,
   * so a page of twelve says nothing about whether there are seventy behind
   * it. The grid's "12 of 70" needs the second number.
   */
  matching: number;
  /** How many of the current results are in / out of stock. */
  stock: { inStock: number; outOfStock: number };
  /**
   * The cheapest and dearest product in the catalogue, in minor units.
   *
   * Deliberately NOT narrowed by the current filters. The slider's ends are
   * the track itself: if they moved every time the handles moved, dragging
   * the top handle down would shrink the track under it and the control
   * would walk away from the shopper. Bounds are the catalogue; the handles
   * are the choice.
   */
  priceBounds: { floor: Minor; ceiling: Minor };
};

/**
 * How many products each filter choice would return, given the others.
 *
 * Drill-down faceting: every count is computed with all the *other* active
 * filters applied, so the number beside a choice is exactly what clicking it
 * yields. Three small grouped queries rather than one per choice.
 */
export async function facetCounts(
  query: ProductListQuery,
  exec: Executor = db()
): Promise<FacetCounts> {
  const d = exec as ReturnType<typeof getDb>;

  const [categoryWhere, collectionWhere, onSaleWhere, stockWhere, allWhere] = await Promise.all([
    productFilters(query, d, 'category'),
    productFilters(query, d, 'collection'),
    productFilters(query, d, 'onSale'),
    productFilters(query, d, 'availability'),
    // No omission: this one counts the query exactly as asked, which is what
    // makes it the denominator rather than another facet.
    productFilters(query, d),
  ]);

  const [categoryRows, collectionRows, onSaleRows, stockRows, boundsRows, matchingRows] =
    await Promise.all([
    categoryWhere === null
      ? Promise.resolve([])
      : d.execute<{ slug: string; n: number }>(sql`
          select root.slug as slug, count(distinct ${products}.id)::int as n
          from ${categories} root
          join ${categories} c
            -- Parenthesised deliberately: an unbracketed OR in a join
            -- condition silently changes meaning the moment anyone adds an
            -- AND beside it.
            on (c.path = root.path or c.path like root.path || '/%')
          join ${productCategories} pc on pc.category_id = c.id
          join ${products} on ${products}.id = pc.product_id
          where root.depth = 0
            and root.is_active = true and root.deleted_at is null
            and c.is_active = true and c.deleted_at is null
            and ${and(...categoryWhere)}
          group by root.slug
        `),

    collectionWhere === null
      ? Promise.resolve([])
      : d.execute<{ slug: string; n: number }>(sql`
          select col.slug as slug, count(distinct ${products}.id)::int as n
          from ${collections} col
          join ${collectionProducts} cp on cp.collection_id = col.id
          join ${products} on ${products}.id = cp.product_id
          where col.is_active = true and col.deleted_at is null
            and ${and(...collectionWhere)}
          group by col.slug
        `),

    onSaleWhere === null
      ? Promise.resolve([])
      : d.execute<{ n: number }>(sql`
          select count(*)::int as n from ${products}
          where ${and(...onSaleWhere)} and ${products}.on_sale = true
        `),

    // Both stock counts in one pass, each with the *other* filters applied —
    // so "In stock 34" is exactly what ticking that box returns.
    stockWhere === null
      ? Promise.resolve([])
      : d.execute<{ in_stock: number; out_of_stock: number }>(sql`
          select
            count(*) filter (where ${availableToSell} > 0)::int as in_stock,
            count(*) filter (where ${availableToSell} = 0)::int as out_of_stock
          from ${products} where ${and(...stockWhere)}
        `),

    d.execute<{ floor: string | null; ceiling: string | null }>(sql`
      select min(${products.minPrice})::text as floor,
             max(${products.maxPrice})::text as ceiling
      from ${products} where ${liveProduct()}
    `),

    allWhere === null
      ? Promise.resolve([])
      : d.execute<{ n: number }>(sql`
          select count(*)::int as n from ${products} where ${and(...allWhere)}
        `),
  ]);

  const rows = <T,>(result: unknown): T[] =>
    Array.isArray(result) ? (result as T[]) : ((result as { rows: T[] }).rows ?? []);

  return {
    categories: Object.fromEntries(
      rows<{ slug: string; n: number }>(categoryRows).map((r) => [r.slug, Number(r.n)])
    ),
    collections: Object.fromEntries(
      rows<{ slug: string; n: number }>(collectionRows).map((r) => [r.slug, Number(r.n)])
    ),
    onSale: Number(rows<{ n: number }>(onSaleRows)[0]?.n ?? 0),
    matching: Number(rows<{ n: number }>(matchingRows)[0]?.n ?? 0),
    stock: {
      inStock: Number(rows<{ in_stock: number }>(stockRows)[0]?.in_stock ?? 0),
      outOfStock: Number(rows<{ out_of_stock: number }>(stockRows)[0]?.out_of_stock ?? 0),
    },
    priceBounds: (() => {
      const r = rows<{ floor: string | null; ceiling: string | null }>(boundsRows)[0];
      // An empty catalogue has no bounds to report. Zero to zero is the
      // honest answer and the rail hides the slider rather than drawing a
      // track with invented ends.
      const toMinor = (v: string | null) => (v == null ? (0 as Minor) : (Math.round(Number(v) * 100) as Minor));
      return { floor: toMinor(r?.floor ?? null), ceiling: toMinor(r?.ceiling ?? null) };
    })(),
  };
}

/**
 * The commonest price in the catalogue, in minor units.
 *
 * Used only to illustrate a bundle offer's tiers. The modal price rather
 * than the mean or the midpoint, because the illustration should look like
 * a product someone will actually see — the mean of a ₹299 sock and a
 * ₹6,999 coat is a price nothing is sold at.
 *
 * Null for an empty catalogue, and the banner then does not render; it will
 * not invent a price to illustrate with.
 */
export async function commonestPrice(exec: Executor = db()): Promise<Minor | null> {
  const d = exec as ReturnType<typeof getDb>;
  const rows = await d.execute<{ p: string; n: number }>(sql`
    select ${products.minPrice}::text as p, count(*)::int as n
    from ${products}
    where ${liveProduct()} and ${products.minPrice} is not null
    group by 1
    order by n desc, p asc
    limit 1
  `);
  const list = Array.isArray(rows) ? rows : ((rows as { rows: { p: string }[] }).rows ?? []);
  const top = list[0] as { p: string } | undefined;
  return top ? (Math.round(Number(top.p) * 100) as Minor) : null;
}

/**
 * Cards for an explicit list of slugs, in the order asked for.
 *
 * ── Why this exists rather than a search ───────────────────────────────────
 * Hand-picked sections store slugs, and the first implementation resolved
 * them through full-text search — which does not work: `websearch_to_tsquery`
 * on "field-oversized-hoodie" does not match the product titled "Field
 * Oversized Hoodie", so a hand-picked row rendered empty. A slug is an exact
 * key and deserves an exact lookup.
 *
 * ── Why the order is restored in JavaScript ────────────────────────────────
 * Postgres returns rows in whatever order suits it; `IN` promises nothing.
 * The order here IS the merchandising decision, so it is reimposed against
 * the list that was asked for. Slugs that no longer exist simply drop out,
 * which is why the result can be shorter than the request.
 */
export async function listProductCardsBySlugs(
  slugs: string[],
  exec: Executor = db()
): Promise<ProductCard[]> {
  if (slugs.length === 0) return [];
  const d = exec as ReturnType<typeof getDb>;

  const rows = await d
    .select({
      ...cardColumns,
      primaryImageUrl: primaryImage,
      secondaryImageUrl: secondaryImage,
      swatchHexes,
      variants: cardVariants,
      available: availableToSell,
      unitsSold,
      primaryImageAlt: primaryImageAlt,
      compareAtPrice: cardCompareAt,
    })
    .from(products)
    .where(and(liveProduct(), inArray(products.slug, slugs)));

  const bySlug = new Map(rows.map((r) => [r.slug as string, toCard(r)]));
  return slugs.map((s) => bySlug.get(s)).filter((c): c is ProductCard => c !== undefined);
}

/**
 * The cheapest live product in one category, as a price only.
 *
 * ── Why this exists ────────────────────────────────────────────────────────
 * The home page's category band shows "from ₹999" on each tile, and it got
 * that by calling `loadShopData` once per tile. That is the full page
 * loader: a listing query, six facet-count queries, the collection list and
 * the bundle offer — roughly ten round trips, to read one number. Five tiles
 * meant about fifty queries for five prices.
 *
 * Round trips are the cost that matters here. Each one to a managed Postgres
 * is milliseconds at best and far more from a cold function, so the fix is
 * to ask for the one thing needed.
 */
export async function cheapestInCategory(
  slug: string,
  exec: Executor = db()
): Promise<{ minPrice: Minor; currency: string } | null> {
  const d = exec as ReturnType<typeof getDb>;
  const ids = await categorySubtreeIds(slug, d);
  if (ids.length === 0) return null;

  const [row] = await d
    .select({ minPrice: products.minPrice, currency: products.currency })
    .from(products)
    .where(
      and(
        liveProduct(),
        sql`exists (select 1 from ${productCategories} pc
                    where pc.product_id = ${products}.id and pc.category_id in ${ids})`
      )
    )
    .orderBy(asc(products.minPrice))
    .limit(1);

  if (!row || row.minPrice == null) return null;
  return {
    minPrice: Math.round(Number(row.minPrice) * 100) as Minor,
    currency: row.currency,
  };
}

export async function listProducts(
  query: ProductListQuery,
  exec: Executor = db()
): Promise<ProductListResult> {
  const d = exec as ReturnType<typeof getDb>;
  const cursor = decodeCursor(query.cursor);

  const filters = await productFilters(query, d);
  if (filters === null) return { items: [], nextCursor: null };
  const where: (SQL | undefined)[] = [...filters];

  const keyset = keysetPredicate(query.sort, cursor);
  if (keyset) where.push(keyset);

  const order =
    query.sort === 'relevance' && query.q
      ? [
          desc(sql`ts_rank(${products.searchVector}, websearch_to_tsquery('english', ${query.q}))`),
          asc(products.id),
        ]
      : orderBy(query.sort, Boolean(query.q));

  const rows = await d
    .select({
      ...cardColumns,
      primaryImageUrl: primaryImage,
      secondaryImageUrl: secondaryImage,
      swatchHexes,
      variants: cardVariants,
      available: availableToSell,
      unitsSold,
      primaryImageAlt: primaryImageAlt,
      compareAtPrice: cardCompareAt,
    })
    .from(products)
    .where(and(...where.filter(Boolean)))
    .orderBy(...order)
    .limit(query.limit + 1);

  const { items, hasMore } = takePage(rows.map(toCard), query.limit);
  const last = items[items.length - 1];

  return {
    items,
    nextCursor:
      hasMore && last
        ? encodeCursor({
            k: cursorKeyFor(query.sort, last),
            // Only "best selling" needs a second key; every other ordering
            // reaches a total order with one plus the id.
            k2: query.sort === 'best_selling' ? last.createdAt.toISOString() : null,
            id: last.id,
          })
        : null,
  };
}

/* ------------------------------------------------------------------ *
 *  Product detail
 * ------------------------------------------------------------------ */

export type ProductDetail = Awaited<ReturnType<typeof getProductBySlug>>;

/**
 * Full PDP payload.
 *
 * `includeUnpublished` exists for the admin preview path only. It defaults to
 * false, so the storefront cannot accidentally render a draft: a caller must
 * ask for it, and every route that does is permission-gated.
 */
export async function getProductBySlug(
  slug: string,
  options: { includeUnpublished?: boolean } = {},
  exec: Executor = db()
) {
  const d = exec as ReturnType<typeof getDb>;

  const visibility = options.includeUnpublished ? isNull(products.deletedAt) : liveProduct();

  const [product] = await d
    .select({
      id: products.id,
      slug: products.slug,
      title: products.title,
      shortDescription: products.shortDescription,
      description: products.description,
      status: products.status,
      productType: products.productType,
      minPrice: products.minPrice,
      maxPrice: products.maxPrice,
      currency: products.currency,
      onSale: products.onSale,
      seoTitle: products.seoTitle,
      seoDescription: products.seoDescription,
      ratingAverageBps: products.ratingAverageBps,
      ratingCount: products.ratingCount,
      version: products.version,
      publishedAt: products.publishedAt,
      createdAt: products.createdAt,
      updatedAt: products.updatedAt,
      brandName: brands.name,
      brandSlug: brands.slug,
    })
    .from(products)
    .leftJoin(brands, eq(brands.id, products.brandId))
    .where(and(eq(products.slug, slug), visibility))
    .limit(1);

  if (!product) return null;

  const variantVisibility = options.includeUnpublished
    ? isNull(productVariants.deletedAt)
    : liveVariant();

  const [variants, images, cats, attributes] = await Promise.all([
    d
      .select({
        id: productVariants.id,
        sku: productVariants.sku,
        title: productVariants.title,
        price: productVariants.price,
        compareAtPrice: productVariants.compareAtPrice,
        currency: productVariants.currency,
        options: productVariants.options,
        weightGrams: productVariants.weightGrams,
        isActive: productVariants.isActive,
        position: productVariants.position,
        version: productVariants.version,
      })
      .from(productVariants)
      .where(and(eq(productVariants.productId, product.id), variantVisibility))
      .orderBy(asc(productVariants.position), asc(productVariants.id)),

    d
      .select({
        id: productImages.id,
        url: productImages.url,
        alt: productImages.alt,
        role: productImages.role,
        isPrimary: productImages.isPrimary,
        position: productImages.position,
        variantId: productImages.variantId,
        width: productImages.width,
        height: productImages.height,
      })
      .from(productImages)
      .where(eq(productImages.productId, product.id))
      .orderBy(desc(productImages.isPrimary), asc(productImages.position), asc(productImages.id)),

    d
      .select({
        id: categories.id,
        slug: categories.slug,
        name: categories.name,
        path: categories.path,
        isPrimary: productCategories.isPrimary,
      })
      .from(productCategories)
      .innerJoin(categories, eq(categories.id, productCategories.categoryId))
      .where(eq(productCategories.productId, product.id))
      .orderBy(desc(productCategories.isPrimary), asc(categories.name)),

    d
      .select({
        id: productAttributeValues.id,
        key: productAttributes.key,
        label: productAttributes.label,
        scope: productAttributes.scope,
        value: productAttributeValues.value,
        position: productAttributes.position,
      })
      .from(productAttributeValues)
      .innerJoin(productAttributes, eq(productAttributes.id, productAttributeValues.attributeId))
      .where(eq(productAttributeValues.productId, product.id))
      .orderBy(asc(productAttributes.position), asc(productAttributes.label)),
  ]);

  return { ...product, variants, images, categories: cats, attributes };
}

/* ------------------------------------------------------------------ *
 *  Related products
 * ------------------------------------------------------------------ */

/**
 * "You may also like" — live products sharing a category, cheapest join first.
 * Deliberately simple: no behavioural data exists yet, and a fabricated
 * recommendation signal is worse than an honest category match.
 */
export async function listRelatedProducts(
  productId: string,
  limit = 8,
  exec: Executor = db()
): Promise<ProductCard[]> {
  const d = exec as ReturnType<typeof getDb>;

  const rows = await d
    .select({
      ...cardColumns,
      primaryImageUrl: primaryImage,
      secondaryImageUrl: secondaryImage,
      swatchHexes,
      variants: cardVariants,
      available: availableToSell,
      unitsSold,
      primaryImageAlt: primaryImageAlt,
      compareAtPrice: cardCompareAt,
    })
    .from(products)
    .where(
      and(
        liveProduct(),
        sql`${products}.id <> ${productId}`,
        sql`exists (
          select 1 from ${productCategories} pc
          where pc.product_id = ${products}.id
            and pc.category_id in (
              select category_id from ${productCategories} where product_id = ${productId}
            ))`
      )
    )
    .orderBy(desc(products.createdAt), desc(products.id))
    .limit(limit);

  return rows.map(toCard);
}

/* ------------------------------------------------------------------ *
 *  Categories
 * ------------------------------------------------------------------ */

export type CategoryNode = {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  imageUrl: string | null;
  path: string;
  depth: number;
  position: number;
  productCount: number;
  children: CategoryNode[];
};

/**
 * The full active category tree with live product counts.
 *
 * Assembled in one query and nested in memory. A tree bounded to depth 5 is
 * small enough that fetching it whole beats a query per level, and the
 * navigation needs all of it anyway.
 */
export async function getCategoryTree(exec: Executor = db()): Promise<CategoryNode[]> {
  const d = exec as ReturnType<typeof getDb>;

  const rows = await d
    .select({
      id: categories.id,
      parentId: categories.parentId,
      slug: categories.slug,
      name: categories.name,
      description: categories.description,
      imageUrl: categories.imageUrl,
      path: categories.path,
      depth: categories.depth,
      position: categories.position,
      /**
       * Live products in this category AND everything beneath it.
       *
       * Must match what clicking the category actually shows. Counting only
       * direct assignments made every parent read "Men (0)" while the filter
       * returned four products, because products are assigned to leaf
       * categories. The subtree is resolved by the same `path` prefix scan
       * the filter uses, so the two cannot disagree.
       */
      productCount: sql<number>`(
        select count(distinct pc.product_id)::int
        from ${productCategories} pc
        join ${products} p on p.id = pc.product_id
        join ${categories} c on c.id = pc.category_id
        where (c.id = ${categories}.id or c.path like ${categories}.path || '/%')
          and c.is_active = true and c.deleted_at is null
          and p.status = 'active' and p.deleted_at is null
      )`,
    })
    .from(categories)
    .where(and(eq(categories.isActive, true), isNull(categories.deletedAt)))
    .orderBy(asc(categories.depth), asc(categories.position), asc(categories.name));

  const byId = new Map<string, CategoryNode>();
  for (const r of rows) {
    byId.set(r.id, { ...r, productCount: Number(r.productCount), children: [] });
  }

  const roots: CategoryNode[] = [];
  for (const r of rows) {
    const node = byId.get(r.id)!;
    const parent = r.parentId ? byId.get(r.parentId) : undefined;
    if (parent) parent.children.push(node);
    else roots.push(node);
  }
  return roots;
}

export async function getCategoryBySlug(slug: string, exec: Executor = db()) {
  const d = exec as ReturnType<typeof getDb>;
  const [row] = await d
    .select()
    .from(categories)
    .where(and(eq(categories.slug, slug), eq(categories.isActive, true), isNull(categories.deletedAt)))
    .limit(1);
  return row ?? null;
}

/** Ancestor chain for breadcrumbs, derived from the materialised path. */
export async function getCategoryAncestors(path: string, exec: Executor = db()) {
  const segments = path.split('/').filter(Boolean);
  if (segments.length <= 1) return [];

  const prefixes: string[] = [];
  let acc = '';
  for (const segment of segments.slice(0, -1)) {
    acc += `/${segment}`;
    prefixes.push(acc);
  }

  const d = exec as ReturnType<typeof getDb>;
  const rows = await d
    .select({ slug: categories.slug, name: categories.name, path: categories.path })
    .from(categories)
    .where(and(inArray(categories.path, prefixes), isNull(categories.deletedAt)))
    .orderBy(asc(categories.depth));
  return rows;
}

/* ------------------------------------------------------------------ *
 *  Collections
 * ------------------------------------------------------------------ */

export async function listActiveCollections(exec: Executor = db()) {
  const d = exec as ReturnType<typeof getDb>;
  return d
    .select({
      id: collections.id,
      slug: collections.slug,
      title: collections.title,
      description: collections.description,
      heroImageUrl: collections.heroImageUrl,
      position: collections.position,
      productCount: sql<number>`(
        select count(*)::int from ${collectionProducts} cp
        join ${products} p on p.id = cp.product_id
        where cp.collection_id = ${collections}.id
          and p.status = 'active' and p.deleted_at is null
      )`,
    })
    .from(collections)
    .where(and(eq(collections.isActive, true), isNull(collections.deletedAt)))
    .orderBy(asc(collections.position), asc(collections.title));
}

export async function getCollectionBySlug(slug: string, exec: Executor = db()) {
  const d = exec as ReturnType<typeof getDb>;
  const [row] = await d
    .select()
    .from(collections)
    .where(and(eq(collections.slug, slug), eq(collections.isActive, true), isNull(collections.deletedAt)))
    .limit(1);
  return row ?? null;
}

/* ------------------------------------------------------------------ *
 *  Filter facets
 * ------------------------------------------------------------------ */

/**
 * Filterable attribute values with the number of live products behind each.
 *
 * Counts are computed against live products only, so a filter can never
 * advertise results that a customer would not be allowed to see.
 */
export async function getFilterFacets(exec: Executor = db()) {
  const d = exec as ReturnType<typeof getDb>;

  const rows = await d
    .select({
      attributeId: productAttributes.id,
      key: productAttributes.key,
      label: productAttributes.label,
      valueId: productAttributeValues.id,
      value: productAttributeValues.value,
      productCount: sql<number>`count(distinct ${products}.id)::int`,
    })
    .from(productAttributes)
    .innerJoin(
      productAttributeValues,
      eq(productAttributeValues.attributeId, productAttributes.id)
    )
    .innerJoin(products, eq(products.id, productAttributeValues.productId))
    .where(and(eq(productAttributes.isFilterable, true), liveProduct()))
    .groupBy(
      productAttributes.id,
      productAttributes.key,
      productAttributes.label,
      productAttributes.position,
      productAttributeValues.id,
      productAttributeValues.value
    )
    .orderBy(asc(productAttributes.position), asc(productAttributeValues.value));

  const grouped = new Map<
    string,
    { key: string; label: string; values: { id: string; value: string; productCount: number }[] }
  >();

  for (const r of rows) {
    const entry = grouped.get(r.attributeId) ?? { key: r.key, label: r.label, values: [] };
    entry.values.push({ id: r.valueId, value: r.value, productCount: Number(r.productCount) });
    grouped.set(r.attributeId, entry);
  }

  return [...grouped.values()];
}

/** Live price floor and ceiling, for the price-range filter bounds. */
export async function getPriceBounds(exec: Executor = db()) {
  const d = exec as ReturnType<typeof getDb>;
  const [row] = await d
    .select({
      min: sql<string | null>`min(${products.minPrice})`,
      max: sql<string | null>`max(${products.maxPrice})`,
    })
    .from(products)
    .where(liveProduct());
  return {
    min: row?.min ? Math.round(Number(row.min) * 100) : 0,
    max: row?.max ? Math.round(Number(row.max) * 100) : 0,
  };
}

/* ------------------------------------------------------------------ *
 *  Admin reads
 * ------------------------------------------------------------------ */

export async function adminListProducts(query: AdminProductListQuery, exec: Executor = db()) {
  const d = exec as ReturnType<typeof getDb>;
  const cursor = decodeCursor(query.cursor);
  const where: (SQL | undefined)[] = [];

  if (!query.includeDeleted) where.push(isNull(products.deletedAt));
  if (query.status) where.push(eq(products.status, query.status));
  if (query.q) {
    where.push(
      or(
        sql`${products.searchVector} @@ websearch_to_tsquery('english', ${query.q})`,
        sql`${products.title} ilike ${'%' + query.q + '%'}`,
        sql`${products.slug} ilike ${'%' + query.q + '%'}`
      )
    );
  }
  if (query.category) {
    where.push(
      sql`exists (select 1 from ${productCategories} pc
                  where pc.product_id = ${products}.id and pc.category_id = ${query.category})`
    );
  }
  if (cursor) {
    where.push(
      or(
        sql`${products.createdAt} < ${sql`${String(cursor.k)}::timestamptz`}`,
        and(
          sql`${products.createdAt} = ${sql`${String(cursor.k)}::timestamptz`}`,
          sql`${products}.id < ${cursor.id}`
        )
      )
    );
  }

  const rows = await d
    .select({
      id: products.id,
      slug: products.slug,
      title: products.title,
      status: products.status,
      productType: products.productType,
      minPrice: products.minPrice,
      maxPrice: products.maxPrice,
      currency: products.currency,
      onSale: products.onSale,
      version: products.version,
      publishedAt: products.publishedAt,
      archivedAt: products.archivedAt,
      deletedAt: products.deletedAt,
      createdAt: products.createdAt,
      updatedAt: products.updatedAt,
      variantCount: sql<number>`(
        select count(*)::int from ${productVariants} v
        where v.product_id = ${products}.id and v.deleted_at is null
      )`,
      primaryImageUrl: primaryImage,
    })
    .from(products)
    .where(where.length ? and(...where.filter(Boolean)) : undefined)
    .orderBy(desc(products.createdAt), desc(products.id))
    .limit(query.limit + 1);

  const { items, hasMore } = takePage(rows, query.limit);
  const last = items[items.length - 1];

  return {
    items: items.map((r) => ({ ...r, variantCount: Number(r.variantCount) })),
    nextCursor: hasMore && last ? encodeCursor({ k: last.createdAt.toISOString(), id: last.id }) : null,
  };
}

export async function adminGetProduct(productId: string, exec: Executor = db()) {
  const d = exec as ReturnType<typeof getDb>;
  const [row] = await d.select().from(products).where(eq(products.id, productId)).limit(1);
  if (!row) return null;
  const detail = await getProductBySlug(row.slug, { includeUnpublished: true }, d);
  return detail;
}

/** Every live product slug, for sitemap generation. */
export async function listPublishedSlugs(exec: Executor = db()) {
  const d = exec as ReturnType<typeof getDb>;
  return d
    .select({ slug: products.slug, updatedAt: products.updatedAt })
    .from(products)
    .where(liveProduct())
    .orderBy(desc(products.updatedAt));
}
