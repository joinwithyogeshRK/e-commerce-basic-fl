import { and, desc, eq, isNull, lt, or, sql, type SQL } from 'drizzle-orm';
import { getDb, type Executor } from '@/core/db/client';
import { brands, products, productVariants } from './schema';
import type { Minor } from '@/core/money';

/**
 * Catalog read repository.
 *
 * Repositories own SQL and return plain data. Services call them; route
 * handlers and components never build queries. That boundary is what keeps a
 * query from being written twice in two slightly different, slightly wrong
 * ways.
 *
 * Pagination is keyset, not OFFSET. `OFFSET 50000` makes Postgres walk and
 * discard 50,000 rows on every request, so deep pages get slower the further
 * a crawler goes. A cursor on (created_at, id) is an index seek regardless of
 * depth, and it does not skip or duplicate rows when the catalogue changes
 * between pages.
 */

export type ProductListItem = {
  id: string;
  slug: string;
  title: string;
  brandName: string | null;
  minPrice: Minor | null;
  maxPrice: Minor | null;
  currency: string;
  ratingAverageBps: number;
  ratingCount: number;
  createdAt: Date;
};

export type ListProductsParams = {
  limit: number;
  cursor?: string | null;
  categoryId?: string;
  brandId?: string;
  sellerId?: string;
  sort?: 'newest' | 'price_asc' | 'price_desc' | 'rating';
};

export function encodeCursor(row: { createdAt: Date; id: string }): string {
  return Buffer.from(`${row.createdAt.toISOString()}|${row.id}`).toString('base64url');
}

export function decodeCursor(cursor: string): { createdAt: Date; id: string } | null {
  try {
    const [iso, id] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
    const createdAt = new Date(iso);
    if (Number.isNaN(createdAt.getTime()) || !id) return null;
    return { createdAt, id };
  } catch {
    return null;
  }
}

export async function listProducts(
  params: ListProductsParams,
  exec: Executor = getDb()
): Promise<{ items: ProductListItem[]; nextCursor: string | null; hasMore: boolean }> {
  const db = exec as ReturnType<typeof getDb>;

  const conditions: (SQL | undefined)[] = [
    eq(products.status, 'active'),
    isNull(products.deletedAt),
  ];

  if (params.brandId) conditions.push(eq(products.brandId, params.brandId));
  if (params.sellerId) conditions.push(eq(products.sellerId, params.sellerId));

  // Keyset predicate: strictly "older than" the cursor, tie-broken by id so
  // products sharing a timestamp are neither skipped nor repeated.
  if (params.cursor) {
    const c = decodeCursor(params.cursor);
    if (c) {
      conditions.push(
        or(
          lt(products.createdAt, c.createdAt),
          and(eq(products.createdAt, c.createdAt), lt(products.id, c.id))
        )
      );
    }
  }

  // Fetch one extra row to determine hasMore without a second COUNT query.
  const rows = await db
    .select({
      id: products.id,
      slug: products.slug,
      title: products.title,
      brandName: brands.name,
      minPrice: products.minPrice,
      maxPrice: products.maxPrice,
      currency: products.currency,
      ratingAverageBps: products.ratingAverageBps,
      ratingCount: products.ratingCount,
      createdAt: products.createdAt,
    })
    .from(products)
    .leftJoin(brands, eq(brands.id, products.brandId))
    .where(and(...conditions.filter(Boolean)))
    .orderBy(desc(products.createdAt), desc(products.id))
    .limit(params.limit + 1);

  const hasMore = rows.length > params.limit;
  const items = hasMore ? rows.slice(0, params.limit) : rows;

  return {
    items,
    hasMore,
    nextCursor: hasMore && items.length ? encodeCursor(items[items.length - 1]) : null,
  };
}

/**
 * Product detail with its variants in ONE round trip.
 *
 * Fetching variants in a loop over products is the N+1 pattern that turns a
 * 20-product page into 21 queries; the aggregate below keeps it at one.
 */
export async function getProductBySlug(slug: string, exec: Executor = getDb()) {
  const db = exec as ReturnType<typeof getDb>;

  const [row] = await db
    .select({
      id: products.id,
      slug: products.slug,
      title: products.title,
      description: products.description,
      sellerId: products.sellerId,
      brandName: brands.name,
      currency: products.currency,
      ratingAverageBps: products.ratingAverageBps,
      ratingCount: products.ratingCount,
      variants: sql<
        Array<{ id: string; sku: string; price: string; options: Record<string, string> }>
      >`COALESCE(
        (
          SELECT json_agg(json_build_object(
                   'id', v.id, 'sku', v.sku, 'price', v.price, 'options', v.options
                 ) ORDER BY v.position, v.created_at)
            FROM ${productVariants} v
           WHERE v.product_id = ${products.id}
             AND v.is_active = true
             AND v.deleted_at IS NULL
        ), '[]'::json)`,
    })
    .from(products)
    .leftJoin(brands, eq(brands.id, products.brandId))
    .where(
      and(eq(products.slug, slug), eq(products.status, 'active'), isNull(products.deletedAt))
    )
    .limit(1);

  return row ?? null;
}
