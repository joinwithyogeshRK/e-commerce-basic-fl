import { and, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { getDb, type Executor } from '@/core/db/client';
import { fromNumericString, type Minor } from '@/core/money';
import { orders, returns } from '@/modules/orders/schema';
import { reviews } from '@/modules/platform/schema';

const db = () => getDb();

/**
 * The numbers the shop's overview screen is built from.
 *
 * ── Why this is one module and not four reads in the page ──────────────────
 * The overview previously called the order list and the inventory summary
 * and derived everything else from the six rows it happened to have fetched
 * — which is why its "awaiting payment" tile read 5 and meant "5 of the most
 * recent 6", not "5 orders in the shop". A tile that counts a page of
 * results is a tile that changes when the page size changes, and nothing
 * about it says so.
 *
 * Each figure here is a count or a sum over the whole table, so a number on
 * the screen means what a person would assume it means.
 *
 * ── Why revenue is grouped by currency ─────────────────────────────────────
 * Money in different currencies cannot be added. The shop trades in rupees,
 * but one legacy order was placed in dollars, and a single "total revenue"
 * figure would either have to drop it or pretend a dollar is a rupee. Both
 * are wrong, so the shape is a list and the screen shows each currency on
 * its own line.
 */

/** Fulfilment states where the parcel has not yet left the building. */
const AWAITING_DISPATCH = ['paid', 'processing', 'ready_to_ship'] as const;

/** Return states still needing a decision or a refund from the shop. */
const OPEN_RETURNS = ['requested', 'approved', 'in_transit', 'received'] as const;

export type RevenueLine = {
  currency: string;
  /** Paid orders in this currency. */
  orders: number;
  total: Minor;
};

export type DashboardCounts = {
  /** Every order ever placed, paid or not. */
  totalOrders: number;
  /** Paid, and nobody has handed it to a courier yet. */
  awaitingDispatch: number;
  /** Handed over, not yet delivered. */
  inTransit: number;
  /** Placed, never paid for. Mostly abandoned checkouts. */
  neverPaid: number;
  /** Returns waiting on the shop. */
  openReturns: number;
  /** Customer reviews nobody has approved or rejected. */
  pendingReviews: number;
};

export async function getDashboardRevenue(exec: Executor = db()): Promise<RevenueLine[]> {
  const d = exec as ReturnType<typeof getDb>;

  // Partially refunded still counts as money taken: the refund is netted off
  // by the refund record, not by pretending the sale never happened. Only
  // fully refunded and unpaid orders are excluded.
  const rows = await d
    .select({
      currency: orders.currency,
      orders: sql<number>`count(*)::int`,
      total: sql<string>`COALESCE(SUM(${orders.grandTotal}), 0)::numeric(12,2)`,
    })
    .from(orders)
    .where(inArray(orders.paymentStatus, ['paid', 'partially_refunded']))
    .groupBy(orders.currency)
    .orderBy(sql`SUM(${orders.grandTotal}) DESC`);

  return rows.map((r) => ({
    currency: r.currency,
    orders: Number(r.orders),
    total: fromNumericString(String(r.total)),
  }));
}

export async function getDashboardCounts(exec: Executor = db()): Promise<DashboardCounts> {
  const d = exec as ReturnType<typeof getDb>;

  // One round trip. Six separate counts over three tables is six round trips
  // to a database that is not on this machine, on a page opened all day.
  const [row] = await d
    .select({
      totalOrders: sql<number>`count(*)::int`,
      awaitingDispatch: sql<number>`
        COALESCE(SUM(CASE WHEN ${orders.fulfillmentStatus} IN ('paid', 'processing', 'ready_to_ship')
          THEN 1 ELSE 0 END), 0)::int`,
      inTransit: sql<number>`
        COALESCE(SUM(CASE WHEN ${orders.fulfillmentStatus} IN ('shipped', 'in_transit', 'out_for_delivery')
          THEN 1 ELSE 0 END), 0)::int`,
      neverPaid: sql<number>`
        COALESCE(SUM(CASE WHEN ${orders.paymentStatus} = 'unpaid'
          AND ${orders.status} NOT IN ('cancelled', 'returned')
          THEN 1 ELSE 0 END), 0)::int`,
    })
    .from(orders);

  const [[openReturns], [pendingReviews]] = await Promise.all([
    d
      .select({ n: sql<number>`count(*)::int` })
      .from(returns)
      .where(inArray(returns.status, [...OPEN_RETURNS])),
    d
      .select({ n: sql<number>`count(*)::int` })
      .from(reviews)
      .where(eq(reviews.status, 'pending')),
  ]);

  return {
    totalOrders: Number(row?.totalOrders ?? 0),
    awaitingDispatch: Number(row?.awaitingDispatch ?? 0),
    inTransit: Number(row?.inTransit ?? 0),
    neverPaid: Number(row?.neverPaid ?? 0),
    openReturns: Number(openReturns?.n ?? 0),
    pendingReviews: Number(pendingReviews?.n ?? 0),
  };
}

/** Paid orders that still need packing, oldest first — the actual work queue. */
export async function listOrdersAwaitingDispatch(limit = 8, exec: Executor = db()) {
  const d = exec as ReturnType<typeof getDb>;

  return d
    .select({
      orderNumber: orders.orderNumber,
      placedAt: orders.placedAt,
      currency: orders.currency,
      grandTotal: orders.grandTotal,
      fulfillmentStatus: orders.fulfillmentStatus,
      customerName: sql<string | null>`${orders.shippingAddress}->>'fullName'`,
    })
    .from(orders)
    .where(
      and(
        isNotNull(orders.fulfillmentStatus),
        inArray(orders.fulfillmentStatus, [...AWAITING_DISPATCH])
      )
    )
    // Oldest first: the order that has been waiting longest is the one that
    // needs doing, which is the opposite of the newest-first order list.
    .orderBy(sql`${orders.placedAt} ASC NULLS LAST`)
    .limit(limit);
}

export { AWAITING_DISPATCH, OPEN_RETURNS };
