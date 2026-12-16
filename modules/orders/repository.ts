import { and, desc, eq, ilike, or, sql, type SQL } from 'drizzle-orm';
import { getDb, type Executor } from '@/core/db/client';
import { toNumericString, type Minor } from '@/core/money';
import { users } from '@/modules/identity/schema';
import { orderItems, orderStatusHistory, orders } from './schema';

/**
 * Order reads.
 *
 * Everything rendered for a placed order comes from the order's own
 * snapshots — title, SKU, options, unit price, address. Nothing joins the
 * catalogue, so renaming, repricing, unpublishing or deleting a product
 * cannot change what a past order says was bought.
 *
 * Customer-facing reads take a `userId` and put it in the predicate. There is
 * no function here that fetches an order by id alone, so no caller can
 * accidentally skip the ownership check.
 */

const db = () => getDb();

export type OrderSummary = {
  orderNumber: string;
  status: string;
  paymentStatus: string;
  currency: string;
  grandTotal: Minor;
  itemCount: number;
  placedAt: Date | null;
  reservationExpiresAt: Date | null;
  createdAt: Date;
};

const summaryColumns = {
  orderNumber: orders.orderNumber,
  status: orders.status,
  paymentStatus: orders.paymentStatus,
  currency: orders.currency,
  grandTotal: orders.grandTotal,
  placedAt: orders.placedAt,
  reservationExpiresAt: orders.reservationExpiresAt,
  createdAt: orders.createdAt,
  itemCount: sql<number>`(
    SELECT COALESCE(SUM(oi.quantity), 0)::int FROM ${orderItems} oi
    WHERE oi.order_id = ${orders}.id
  )`,
};

/** A customer's own orders, newest first. Offset paging over a bounded set. */
export async function listCustomerOrders(
  userId: string,
  page = 1,
  limit = 20,
  exec: Executor = db()
): Promise<{ items: OrderSummary[]; total: number; page: number; pages: number }> {
  const d = exec as ReturnType<typeof getDb>;

  const [{ total }] = await d
    .select({ total: sql<number>`count(*)::int` })
    .from(orders)
    .where(eq(orders.userId, userId));

  const rows = await d
    .select(summaryColumns)
    .from(orders)
    .where(eq(orders.userId, userId))
    .orderBy(desc(orders.createdAt))
    .limit(limit)
    .offset((page - 1) * limit);

  return {
    items: rows.map((r) => ({ ...r, itemCount: Number(r.itemCount) })),
    total: Number(total),
    page,
    pages: Math.max(1, Math.ceil(Number(total) / limit)),
  };
}

export type OrderDetail = {
  orderNumber: string;
  status: string;
  paymentStatus: string;
  currency: string;
  subtotal: Minor;
  discountTotal: Minor;
  shippingTotal: Minor;
  taxTotal: Minor;
  grandTotal: Minor;
  shippingAddress: Record<string, unknown>;
  placedAt: Date | null;
  cancelledAt: Date | null;
  reservationExpiresAt: Date | null;
  createdAt: Date;
  items: {
    productTitle: string;
    variantTitle: string | null;
    sku: string;
    options: Record<string, string>;
    imageUrl: string | null;
    quantity: number;
    unitPrice: Minor;
    lineTotal: Minor;
  }[];
  history: { fromStatus: string | null; toStatus: string; note: string | null; at: Date }[];
};

/**
 * One order, addressed by its human-readable number.
 *
 * `userId` is part of the WHERE clause, not a check afterwards: an order
 * belonging to someone else is simply not found, which is also the right
 * answer to give someone enumerating order numbers.
 *
 * Pass `userId: null` ONLY from an admin route that has already asserted
 * `ORDER_READ_ANY`.
 */
export async function getOrderDetail(
  orderNumber: string,
  userId: string | null,
  exec: Executor = db()
): Promise<OrderDetail | null> {
  const d = exec as ReturnType<typeof getDb>;

  const where = userId
    ? and(eq(orders.orderNumber, orderNumber), eq(orders.userId, userId))
    : eq(orders.orderNumber, orderNumber);

  const [order] = await d.select().from(orders).where(where).limit(1);
  if (!order) return null;

  const [items, history] = await Promise.all([
    d
      .select()
      .from(orderItems)
      .where(eq(orderItems.orderId, order.id))
      .orderBy(orderItems.createdAt),
    d
      .select()
      .from(orderStatusHistory)
      .where(eq(orderStatusHistory.orderId, order.id))
      .orderBy(orderStatusHistory.createdAt),
  ]);

  return {
    orderNumber: order.orderNumber,
    status: order.status,
    paymentStatus: order.paymentStatus,
    currency: order.currency,
    subtotal: order.subtotal,
    discountTotal: order.discountTotal,
    shippingTotal: order.shippingTotal,
    taxTotal: order.taxTotal,
    grandTotal: order.grandTotal,
    shippingAddress: order.shippingAddress,
    placedAt: order.placedAt,
    cancelledAt: order.cancelledAt,
    reservationExpiresAt: order.reservationExpiresAt,
    createdAt: order.createdAt,
    items: items.map((i) => ({
      productTitle: i.productTitle,
      variantTitle: i.variantTitle,
      sku: i.sku,
      options: (i.variantOptions ?? {}) as Record<string, string>,
      imageUrl: i.imageUrl,
      quantity: i.quantity,
      unitPrice: i.unitPrice,
      lineTotal: i.lineTotal,
    })),
    history: history.map((h) => ({
      fromStatus: h.fromStatus,
      toStatus: h.toStatus,
      note: h.note,
      at: h.createdAt,
    })),
  };
}

/* ------------------------------------------------------------------ *
 *  Admin
 * ------------------------------------------------------------------ */

export type AdminOrderQuery = {
  q?: string;
  status?: string;
  paymentStatus?: string;
  page: number;
  limit: number;
};

export async function adminListOrders(query: AdminOrderQuery, exec: Executor = db()) {
  const d = exec as ReturnType<typeof getDb>;
  const where: (SQL | undefined)[] = [];

  if (query.status) where.push(eq(orders.status, query.status as 'pending'));
  if (query.paymentStatus) {
    where.push(eq(orders.paymentStatus, query.paymentStatus as 'unpaid'));
  }
  if (query.q) {
    const like = `%${query.q}%`;
    where.push(
      or(ilike(orders.orderNumber, like), ilike(orders.phone, like), ilike(orders.email, like))
    );
  }

  const predicate = where.length > 0 ? and(...where.filter(Boolean)) : undefined;

  const [{ total }] = await d
    .select({ total: sql<number>`count(*)::int` })
    .from(orders)
    .where(predicate);

  const rows = await d
    .select({
      ...summaryColumns,
      phone: orders.phone,
      email: orders.email,
      customerEmail: users.email,
      shippingAddress: orders.shippingAddress,
    })
    .from(orders)
    .leftJoin(users, eq(users.id, orders.userId))
    .where(predicate)
    .orderBy(desc(orders.createdAt))
    .limit(query.limit)
    .offset((query.page - 1) * query.limit);

  return {
    items: rows.map((r) => ({
      ...r,
      itemCount: Number(r.itemCount),
      // Only what an operator needs to identify the order in a list.
      customerName: (r.shippingAddress as { fullName?: string })?.fullName ?? null,
      shippingAddress: undefined,
    })),
    total: Number(total),
    page: query.page,
    pages: Math.max(1, Math.ceil(Number(total) / query.limit)),
  };
}

/** Reservation state for the admin detail view. */
export async function getOrderReservationInfo(orderNumber: string, exec: Executor = db()) {
  const d = exec as ReturnType<typeof getDb>;
  const [order] = await d
    .select({
      id: orders.id,
      reservationGroupId: orders.reservationGroupId,
      reservationExpiresAt: orders.reservationExpiresAt,
    })
    .from(orders)
    .where(eq(orders.orderNumber, orderNumber))
    .limit(1);

  if (!order?.reservationGroupId) return null;

  const { inventoryReservations } = await import('@/modules/inventory/schema');
  const rows = await d
    .select({
      status: inventoryReservations.status,
      quantity: inventoryReservations.quantity,
      expiresAt: inventoryReservations.expiresAt,
      variantId: inventoryReservations.variantId,
    })
    .from(inventoryReservations)
    .where(eq(inventoryReservations.reservationGroupId, order.reservationGroupId));

  return {
    reservationGroupId: order.reservationGroupId,
    expiresAt: order.reservationExpiresAt,
    lines: rows,
  };
}

/** Money as decimal strings; no float ever reaches a client. */
export function serializeOrderDetail(order: OrderDetail) {
  return {
    orderNumber: order.orderNumber,
    status: order.status,
    paymentStatus: order.paymentStatus,
    currency: order.currency,
    totals: {
      subtotal: toNumericString(order.subtotal),
      discount: toNumericString(order.discountTotal),
      shipping: toNumericString(order.shippingTotal),
      tax: toNumericString(order.taxTotal),
      grandTotal: toNumericString(order.grandTotal),
    },
    /**
     * The same total, untouched.
     *
     * Razorpay is charged in minor units and so is this column, so the
     * payment step uses this rather than parsing the display string back —
     * a round trip through a decimal string and a float is exactly how a
     * rupee goes missing.
     */
    grandTotalMinor: order.grandTotal,
    shippingAddress: order.shippingAddress,
    placedAt: order.placedAt?.toISOString() ?? null,
    cancelledAt: order.cancelledAt?.toISOString() ?? null,
    reservationExpiresAt: order.reservationExpiresAt?.toISOString() ?? null,
    items: order.items.map((i) => ({
      ...i,
      unitPrice: toNumericString(i.unitPrice),
      lineTotal: toNumericString(i.lineTotal),
    })),
    history: order.history.map((h) => ({ ...h, at: h.at.toISOString() })),
  };
}

export function serializeOrderSummary(order: OrderSummary) {
  return {
    orderNumber: order.orderNumber,
    status: order.status,
    paymentStatus: order.paymentStatus,
    currency: order.currency,
    grandTotal: toNumericString(order.grandTotal),
    itemCount: order.itemCount,
    placedAt: order.placedAt?.toISOString() ?? null,
    reservationExpiresAt: order.reservationExpiresAt?.toISOString() ?? null,
    createdAt: order.createdAt.toISOString(),
  };
}
