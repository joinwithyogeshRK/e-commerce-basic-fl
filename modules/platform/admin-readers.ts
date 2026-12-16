import { and, count, desc, eq, gte, isNull, sql } from 'drizzle-orm';
import { getDb } from '@/core/db/client';
import { coupons, reviews } from './schema';
import { brands, categories, products } from '@/modules/catalog/schema';
import { orderItems, orders, returns } from '@/modules/orders/schema';
import { userProfiles } from '@/modules/identity/schema';
import type { Minor } from '@/core/money';

/**
 * Read models for the admin's list screens.
 *
 * All read-only. Each one answers a question an operator actually asks, which
 * is why none of them is a plain `select *`: a brand list is useless without
 * knowing how many products carry the brand, and a review queue is useless
 * without the product it is about.
 */

const db = () => getDb();

/* ------------------------------------------------------------------ *
 *  Catalogue structure
 * ------------------------------------------------------------------ */

export async function listCategoriesWithCounts() {
  const rows = await db()
    .select({
      id: categories.id,
      name: categories.name,
      slug: categories.slug,
      path: categories.path,
      depth: categories.depth,
      position: categories.position,
      isActive: categories.isActive,
      // Products that actually sit in this category, not in its children —
      // a parent showing its subtree's total reads as if it has products of
      // its own, and an operator then cannot tell which are unfiled.
      // `categories.id` written out, not interpolated. Drizzle renders
      // `${'$'}{categories.id}` as a bare `"id"`, which inside a subquery binds to
      // the subquery's own table — silently correlating a row to itself and
      // returning a plausible-looking zero.
      productCount: sql<number>`(
        select count(*)::int from product_categories pc
        where pc.category_id = categories.id
      )`,
    })
    .from(categories)
    .where(isNull(categories.deletedAt))
    .orderBy(categories.path);

  return rows;
}

export async function listBrandsWithCounts() {
  return db()
    .select({
      id: brands.id,
      name: brands.name,
      slug: brands.slug,
      description: brands.description,
      isActive: brands.isActive,
      // Written out for the same reason as in `listCategoriesWithCounts`:
      // interpolated, this became `p.brand_id = p.id` and every brand
      // reported zero products.
      productCount: sql<number>`(
        select count(*)::int from products p
        where p.brand_id = brands.id and p.deleted_at is null
      )`,
    })
    .from(brands)
    .where(isNull(brands.deletedAt))
    .orderBy(brands.name);
}

/* ------------------------------------------------------------------ *
 *  Reviews
 * ------------------------------------------------------------------ */

export type AdminReview = {
  id: string;
  rating: number;
  title: string | null;
  body: string | null;
  status: string;
  productTitle: string;
  productSlug: string;
  authorName: string;
  /** A review tied to a delivered order carries more weight than one that is not. */
  verified: boolean;
  createdAt: Date;
};

export async function listReviews(filters: { status?: string; limit?: number } = {}) {
  const limit = Math.min(filters.limit ?? 50, 200);
  const where = filters.status
    ? eq(reviews.status, filters.status as (typeof reviews.status)['_']['data'])
    : undefined;

  const rows = await db()
    .select({
      id: reviews.id,
      rating: reviews.rating,
      title: reviews.title,
      body: reviews.body,
      status: reviews.status,
      orderId: reviews.orderId,
      createdAt: reviews.createdAt,
      productTitle: products.title,
      productSlug: products.slug,
      firstName: userProfiles.firstName,
      lastName: userProfiles.lastName,
    })
    .from(reviews)
    .innerJoin(products, eq(products.id, reviews.productId))
    .leftJoin(userProfiles, eq(userProfiles.userId, reviews.userId))
    .where(where)
    // Pending first: the queue exists to be cleared.
    .orderBy(sql`case when ${reviews.status} = 'pending' then 0 else 1 end`, desc(reviews.createdAt))
    .limit(limit);

  return rows.map((r) => ({
    id: r.id,
    rating: r.rating,
    title: r.title,
    body: r.body,
    status: r.status,
    productTitle: r.productTitle,
    productSlug: r.productSlug,
    // Surname initial only — enough to read as a person, not enough to
    // identify one from a screen share.
    authorName: displayName(r.firstName, r.lastName),
    verified: r.orderId !== null,
    createdAt: r.createdAt,
  })) satisfies AdminReview[];
}

export async function reviewCounts() {
  const rows = await db()
    .select({ status: reviews.status, n: count() })
    .from(reviews)
    .groupBy(reviews.status);
  return Object.fromEntries(rows.map((r) => [r.status, r.n])) as Record<string, number>;
}

function displayName(first: string | null, last: string | null): string {
  const f = (first ?? '').trim();
  const l = (last ?? '').trim();
  if (!f) return 'Verified buyer';
  return l ? `${f} ${l[0]}.` : f;
}

/* ------------------------------------------------------------------ *
 *  Promotions
 * ------------------------------------------------------------------ */

export async function listCoupons() {
  return db()
    .select({
      id: coupons.id,
      code: coupons.code,
      description: coupons.description,
      discountType: coupons.discountType,
      discountValue: coupons.discountValue,
      minSpend: coupons.minSpend,
      maxDiscount: coupons.maxDiscount,
      currency: coupons.currency,
      usageLimit: coupons.usageLimit,
      usageCount: coupons.usageCount,
      perUserLimit: coupons.perUserLimit,
      startsAt: coupons.startsAt,
      endsAt: coupons.endsAt,
      isActive: coupons.isActive,
    })
    .from(coupons)
    .orderBy(desc(coupons.isActive), coupons.code);
}

/* ------------------------------------------------------------------ *
 *  Returns
 * ------------------------------------------------------------------ */

export async function listReturns(limit = 50) {
  return db()
    .select({
      id: returns.id,
      returnNumber: returns.returnNumber,
      status: returns.status,
      reason: returns.reason,
      refundTotal: returns.refundTotal,
      createdAt: returns.createdAt,
      orderNumber: orders.orderNumber,
      currency: orders.currency,
      itemCount: sql<number>`(
        select coalesce(sum(ri.quantity), 0)::int from return_items ri
        where ri.return_id = returns.id
      )`,
    })
    .from(returns)
    .innerJoin(orders, eq(orders.id, returns.orderId))
    .orderBy(desc(returns.createdAt))
    .limit(limit);
}

/* ------------------------------------------------------------------ *
 *  Reports
 * ------------------------------------------------------------------ */

export type SalesReport = {
  since: Date;
  paidOrders: number;
  grossRevenue: Minor;
  unitsSold: number;
  averageOrderValue: Minor;
  currency: string | null;
  topProducts: { title: string; units: number; revenue: Minor }[];
  byStatus: { status: string; n: number }[];
};

/**
 * Trading over a window.
 *
 * Counts **paid** orders only. An unpaid order is a reservation, not revenue,
 * and reporting it as a sale is how a dashboard ends up contradicting the
 * bank account.
 */
export async function salesReport(days = 30): Promise<SalesReport> {
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const paid = and(eq(orders.paymentStatus, 'paid'), gte(orders.createdAt, since));

  const [[totals], statuses, top] = await Promise.all([
    db()
      .select({
        n: count(),
        revenue: sql<string>`coalesce(sum(${orders.grandTotal}), 0)`,
        currency: sql<string | null>`min(${orders.currency})`,
      })
      .from(orders)
      .where(paid),

    db()
      .select({ status: orders.status, n: count() })
      .from(orders)
      .where(gte(orders.createdAt, since))
      .groupBy(orders.status)
      .orderBy(desc(count())),

    db()
      .select({
        title: orderItems.productTitle,
        units: sql<number>`sum(${orderItems.quantity})::int`,
        revenue: sql<string>`sum(${orderItems.lineTotal})`,
      })
      .from(orderItems)
      .innerJoin(orders, eq(orders.id, orderItems.orderId))
      .where(paid)
      .groupBy(orderItems.productTitle)
      .orderBy(desc(sql`sum(${orderItems.lineTotal})`))
      .limit(8),
  ]);

  const grossRevenue = Math.round(Number(totals?.revenue ?? 0)) as Minor;
  const paidOrders = totals?.n ?? 0;
  const unitsSold = top.reduce((n, t) => n + t.units, 0);

  return {
    since,
    paidOrders,
    grossRevenue,
    unitsSold,
    averageOrderValue: (paidOrders > 0 ? Math.round(grossRevenue / paidOrders) : 0) as Minor,
    currency: totals?.currency ?? null,
    topProducts: top.map((t) => ({
      title: t.title,
      units: t.units,
      revenue: Math.round(Number(t.revenue)) as Minor,
    })),
    byStatus: statuses.map((s) => ({ status: s.status, n: s.n })),
  };
}

/** Stock pressure, for the reports page. */
export async function catalogueHealth() {
  const [[counts]] = await Promise.all([
    db()
      .select({
        published: sql<number>`count(*) filter (where ${products.status} = 'active')::int`,
        draft: sql<number>`count(*) filter (where ${products.status} = 'draft')::int`,
        variants: sql<number>`(select count(*)::int from product_variants)`,
        withoutImage: sql<number>`(
          select count(*)::int from products p
          where p.deleted_at is null
            and not exists (select 1 from product_images i where i.product_id = p.id)
        )`,
      })
      .from(products)
      .where(isNull(products.deletedAt)),
  ]);

  return counts;
}
