import { and, asc, desc, eq, isNull, or, sql, type SQL } from 'drizzle-orm';
import { getDb, type Executor } from '@/core/db/client';
import { productImages, productVariants, products } from '@/modules/catalog/schema';
import { users } from '@/modules/identity/schema';
import { inventory, inventoryMovements, warehouses } from './schema';
import { availableSql, lowStockSql } from './availability';
import type { InventoryListQuery, MovementListQuery } from './validation';

/**
 * Inventory reads for the admin screens.
 *
 * Availability is never recomputed here — it comes from `availability.ts`, so
 * the number an administrator sees is the number `reserveStock` will enforce.
 *
 * Pagination is offset-based rather than keyset, unlike the storefront. These
 * are bounded administrative lists over a few thousand rows that an operator
 * needs to jump around in and sort arbitrarily, and OFFSET is the honest tool
 * for that. The storefront's keyset pagination exists because catalogue
 * listings are unbounded and public; this is neither.
 */

const db = () => getDb();

/**
 * Untracked = a live, sellable variant with NO balance row at all.
 *
 * Its stock is UNKNOWN, not zero. Reporting it as zero would invent
 * information, and creating a zero balance row just to make the category
 * disappear would invent a stock record.
 *
 * Defined once because the count and the list previously used different
 * predicates — the count ignored deleted products and inactive variants, so
 * the two agreed only by accident on data that had neither.
 */
const untrackedVariantPredicate = () =>
  and(
    isNull(productVariants.deletedAt),
    isNull(products.deletedAt),
    eq(productVariants.isActive, true),
    sql`NOT EXISTS (SELECT 1 FROM ${inventory} i WHERE i.variant_id = ${productVariants}.id)`
  );

export type InventoryRow = {
  variantId: string;
  productId: string;
  productTitle: string;
  productSlug: string;
  /** Photograph for this row's colour, or the product's main one. */
  imageUrl: string | null;
  sku: string;
  options: Record<string, string>;
  onHand: number;
  reserved: number;
  safetyStock: number;
  available: number;
  reorderPoint: number;
  isLowStock: boolean;
  warehouseCode: string | null;
  updatedAt: Date | null;
};

/* ------------------------------------------------------------------ *
 *  Overview
 * ------------------------------------------------------------------ */

/**
 * Totals across every tracked balance.
 *
 * Deliberately counts tracked variants, not catalogue variants: a variant
 * with no balance row has unknown stock, not zero stock, and reporting it as
 * zero would invent information.
 */
export async function getInventorySummary(exec: Executor = db()) {
  const d = exec as ReturnType<typeof getDb>;

  const [totals] = await d
    .select({
      trackedVariants: sql<number>`count(*)::int`,
      onHand: sql<number>`COALESCE(SUM(${inventory.onHand}), 0)::int`,
      reserved: sql<number>`COALESCE(SUM(${inventory.reserved}), 0)::int`,
      safetyStock: sql<number>`COALESCE(SUM(${inventory.safetyStock}), 0)::int`,
      available: sql<number>`COALESCE(SUM(${availableSql}), 0)::int`,
      // At or below a configured reorder point.
      lowStock: sql<number>`COALESCE(SUM(CASE WHEN ${lowStockSql} THEN 1 ELSE 0 END), 0)::int`,
      // Tracked, but nothing sellable remains. Distinct from untracked:
      // this variant HAS a balance and that balance is exhausted.
      outOfStock: sql<number>`COALESCE(SUM(CASE WHEN ${availableSql} = 0 THEN 1 ELSE 0 END), 0)::int`,
    })
    .from(inventory);

  const [{ untracked }] = await d
    .select({ untracked: sql<number>`count(*)::int` })
    .from(productVariants)
    .innerJoin(products, eq(products.id, productVariants.productId))
    .where(untrackedVariantPredicate());

  return {
    trackedVariants: Number(totals?.trackedVariants ?? 0),
    onHand: Number(totals?.onHand ?? 0),
    reserved: Number(totals?.reserved ?? 0),
    safetyStock: Number(totals?.safetyStock ?? 0),
    available: Number(totals?.available ?? 0),
    lowStock: Number(totals?.lowStock ?? 0),
    outOfStock: Number(totals?.outOfStock ?? 0),
    /** Live variants with no balance row — stock unknown, not zero. */
    untrackedVariants: Number(untracked ?? 0),
  };
}

/* ------------------------------------------------------------------ *
 *  Inventory list
 * ------------------------------------------------------------------ */

/**
 * The photograph to show beside a stock row.
 *
 * ── Why a lateral subquery ─────────────────────────────────────────────────
 * A plain join on `product_images` multiplies rows before the limit is
 * applied — fifty balances each with four photographs is two hundred rows to
 * page over — and a second query per row is fifty round trips to a database
 * in another region. This resolves one url per row in the same trip, which
 * is the shape `catalog/repository` already uses for product cards.
 *
 * ── Why it prefers the variant's own colour ────────────────────────────────
 * A stock row is one size of one colour, and the point of the thumbnail is
 * to tell Grey Marl from Rosewood at a glance. So an image pinned to a
 * variant of the same colour wins; the product's main photograph is the
 * fallback, which is right for a product that does not vary by colour and
 * honest for one whose colours have not been photographed yet.
 */
const stockThumbnail = sql<string | null>`(
  select i.url from ${productImages} i
  left join ${productVariants} iv on iv.id = i.variant_id
  where i.product_id = ${products}.id
  order by
    (iv.options->>'color' is not null
      and iv.options->>'color' = ${productVariants}.options->>'color') desc,
    i.is_primary desc,
    i.position asc,
    i.id asc
  limit 1
)`;

export async function listInventory(
  query: InventoryListQuery,
  exec: Executor = db()
): Promise<{ items: InventoryRow[]; total: number; page: number; pages: number }> {
  const d = exec as ReturnType<typeof getDb>;
  const where: (SQL | undefined)[] = [isNull(productVariants.deletedAt)];

  if (query.productId) where.push(eq(products.id, query.productId));
  if (query.lowStock) where.push(lowStockSql as SQL);
  if (query.q) {
    const like = `%${query.q}%`;
    where.push(
      or(
        sql`${productVariants.sku} ilike ${like}`,
        sql`${products.title} ilike ${like}`
      )
    );
  }

  const predicate = and(...where.filter(Boolean));

  const [{ total }] = await d
    .select({ total: sql<number>`count(*)::int` })
    .from(inventory)
    .innerJoin(productVariants, eq(productVariants.id, inventory.variantId))
    .innerJoin(products, eq(products.id, productVariants.productId))
    .where(predicate);

  const order = (() => {
    switch (query.sort) {
      case 'available_asc':
        return [asc(availableSql), asc(productVariants.sku)];
      case 'available_desc':
        return [desc(availableSql), asc(productVariants.sku)];
      case 'sku':
        return [asc(productVariants.sku)];
      case 'product':
      default:
        return [asc(products.title), asc(productVariants.sku)];
    }
  })();

  const rows = await d
    .select({
      variantId: inventory.variantId,
      productId: products.id,
      productTitle: products.title,
      productSlug: products.slug,
      imageUrl: stockThumbnail,
      sku: productVariants.sku,
      options: productVariants.options,
      onHand: inventory.onHand,
      reserved: inventory.reserved,
      safetyStock: inventory.safetyStock,
      reorderPoint: inventory.reorderPoint,
      available: availableSql,
      isLowStock: sql<boolean>`(${lowStockSql})`,
      warehouseCode: warehouses.code,
      updatedAt: inventory.updatedAt,
    })
    .from(inventory)
    .innerJoin(productVariants, eq(productVariants.id, inventory.variantId))
    .innerJoin(products, eq(products.id, productVariants.productId))
    .leftJoin(warehouses, eq(warehouses.id, inventory.warehouseId))
    .where(predicate)
    .orderBy(...order)
    .limit(query.limit)
    .offset((query.page - 1) * query.limit);

  return {
    items: rows.map((r) => ({
      ...r,
      options: (r.options ?? {}) as Record<string, string>,
      available: Number(r.available),
      isLowStock: Boolean(r.isLowStock),
    })),
    total: Number(total),
    page: query.page,
    pages: Math.max(1, Math.ceil(Number(total) / query.limit)),
  };
}

/**
 * Live variants that have no balance row at all.
 *
 * Surfaced separately so an administrator can see what has never been
 * received, rather than having those variants silently absent from the
 * inventory screen.
 */
export async function listUntrackedVariants(limit = 50, exec: Executor = db()) {
  const d = exec as ReturnType<typeof getDb>;
  return d
    .select({
      variantId: productVariants.id,
      sku: productVariants.sku,
      options: productVariants.options,
      productTitle: products.title,
      productId: products.id,
    })
    .from(productVariants)
    .innerJoin(products, eq(products.id, productVariants.productId))
    .where(untrackedVariantPredicate())
    .orderBy(asc(products.title), asc(productVariants.sku))
    .limit(limit);
}

/* ------------------------------------------------------------------ *
 *  Movement ledger
 * ------------------------------------------------------------------ */

export type MovementRow = {
  id: string;
  variantId: string;
  sku: string;
  productTitle: string;
  options: Record<string, string>;
  reason: string;
  onHandDelta: number;
  reservedDelta: number;
  /** Running on-hand balance after this movement, derived from the ledger. */
  balanceAfter: number;
  referenceType: string | null;
  note: string | null;
  actorUserId: string | null;
  actorLabel: string | null;
  createdAt: Date;
};

/**
 * Movement history, newest first, with a running balance.
 *
 * `balanceAfter` is computed with a window function over the ledger rather
 * than stored on the row. Storing it would denormalise a value that must
 * always equal the sum of everything before it — exactly the kind of
 * duplicated truth that drifts. Computing it means the number shown is, by
 * construction, what the ledger says.
 *
 * The window runs over the whole partition and is then filtered, so a
 * filtered or paginated view still shows the true balance at that point in
 * history rather than a balance relative to the visible rows.
 */
export async function listMovements(
  query: MovementListQuery,
  exec: Executor = db()
): Promise<{ items: MovementRow[]; total: number; page: number; pages: number }> {
  const d = exec as ReturnType<typeof getDb>;

  // Filters are applied OUTSIDE the CTE and therefore reference its output
  // columns, not the inner `m`/`v` aliases. That is also what keeps
  // `balance_after` honest: the window function runs over the whole partition
  // first, so a filtered page still shows the true balance at that point in
  // history rather than a balance relative to the visible rows.
  const filters: SQL[] = [];
  if (query.variantId) filters.push(sql`ledger.variant_id = ${query.variantId}`);
  if (query.productId) filters.push(sql`ledger.product_id = ${query.productId}`);
  if (query.sku) filters.push(sql`ledger.sku ilike ${`%${query.sku}%`}`);
  if (query.reason) filters.push(sql`ledger.reason = ${query.reason}`);
  if (query.from) filters.push(sql`ledger.created_at >= ${query.from}::timestamptz`);
  if (query.to) filters.push(sql`ledger.created_at <= ${query.to}::timestamptz`);

  const whereSql =
    filters.length > 0
      ? sql.join([sql`where `, sql.join(filters, sql` and `)], sql``)
      : sql``;

  const offset = (query.page - 1) * query.limit;

  const result = await d.execute(sql`
    with ledger as (
      select
        m.id,
        m.variant_id,
        m.reason,
        m.on_hand_delta,
        m.reserved_delta,
        m.reference_type,
        m.note,
        m.actor_user_id,
        m.created_at,
        v.sku,
        v.options,
        v.product_id,
        p.title as product_title,
        sum(m.on_hand_delta) over (
          partition by m.variant_id, m.warehouse_id
          order by m.created_at, m.id
          rows between unbounded preceding and current row
        ) as balance_after
      from ${inventoryMovements} m
      join ${productVariants} v on v.id = m.variant_id
      join ${products} p on p.id = v.product_id
    )
    select
      ledger.*,
      u.email as actor_email,
      count(*) over () as total_rows
    from ledger
    left join ${users} u on u.id = ledger.actor_user_id
    ${whereSql}
    order by ledger.created_at desc, ledger.id desc
    limit ${query.limit} offset ${offset}
  `);

  const rows = (Array.isArray(result) ? result : (result as { rows: unknown[] }).rows) ?? [];
  const list = rows as Record<string, unknown>[];
  const total = list.length > 0 ? Number(list[0].total_rows) : 0;

  return {
    items: list.map((r) => ({
      id: r.id as string,
      variantId: r.variant_id as string,
      sku: r.sku as string,
      productTitle: r.product_title as string,
      options: (r.options ?? {}) as Record<string, string>,
      reason: r.reason as string,
      onHandDelta: Number(r.on_hand_delta),
      reservedDelta: Number(r.reserved_delta),
      balanceAfter: Number(r.balance_after),
      referenceType: (r.reference_type as string | null) ?? null,
      note: (r.note as string | null) ?? null,
      actorUserId: (r.actor_user_id as string | null) ?? null,
      // No user row means the movement came from the system (an expiry sweep),
      // not from an unknown person.
      actorLabel: (r.actor_email as string | null) ?? null,
      createdAt: new Date(r.created_at as string),
    })),
    total,
    page: query.page,
    pages: Math.max(1, Math.ceil(total / query.limit)),
  };
}

/* ------------------------------------------------------------------ *
 *  Variant lookup for the admin forms
 * ------------------------------------------------------------------ */

/** Variant search for the stock forms: SKU, product title or option values. */
export async function searchVariants(term: string, limit = 20, exec: Executor = db()) {
  const d = exec as ReturnType<typeof getDb>;
  const like = `%${term.trim()}%`;

  return d
    .select({
      variantId: productVariants.id,
      sku: productVariants.sku,
      options: productVariants.options,
      productTitle: products.title,
      isActive: productVariants.isActive,
      onHand: sql<number>`COALESCE((
        SELECT i.on_hand FROM ${inventory} i
        WHERE i.variant_id = ${productVariants}.id
        LIMIT 1
      ), 0)::int`,
      tracked: sql<boolean>`EXISTS (
        SELECT 1 FROM ${inventory} i WHERE i.variant_id = ${productVariants}.id
      )`,
    })
    .from(productVariants)
    .innerJoin(products, eq(products.id, productVariants.productId))
    .where(
      and(
        isNull(productVariants.deletedAt),
        isNull(products.deletedAt),
        or(sql`${productVariants.sku} ilike ${like}`, sql`${products.title} ilike ${like}`)
      )
    )
    .orderBy(asc(products.title), asc(productVariants.sku))
    .limit(limit);
}

