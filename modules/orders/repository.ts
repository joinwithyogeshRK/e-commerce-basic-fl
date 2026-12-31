import { and, desc, eq, ilike, or, sql, type SQL } from 'drizzle-orm';
import { getDb, type Executor } from '@/core/db/client';
import { toNumericString, type Minor } from '@/core/money';
import { users } from '@/modules/identity/schema';
import { productVariants, products } from '@/modules/catalog/schema';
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

/** One line of an order, as the history list shows it. */
export type OrderPreviewItem = {
  title: string;
  imageUrl: string | null;
  quantity: number;
  /** Live catalogue slug, or null when the product is no longer sold. */
  slug: string | null;
};

export type OrderSummary = {
  orderNumber: string;
  status: string;
  paymentStatus: string;
  fulfillmentStatus: string | null;
  currency: string;
  grandTotal: Minor;
  itemCount: number;
  preview: OrderPreviewItem[];
  placedAt: Date | null;
  reservationExpiresAt: Date | null;
  createdAt: Date;
};

const summaryColumns = {
  orderNumber: orders.orderNumber,
  status: orders.status,
  paymentStatus: orders.paymentStatus,
  /** Where the parcel is, which is not where the money is. */
  fulfillmentStatus: orders.fulfillmentStatus,
  currency: orders.currency,
  grandTotal: orders.grandTotal,
  placedAt: orders.placedAt,
  reservationExpiresAt: orders.reservationExpiresAt,
  createdAt: orders.createdAt,
  itemCount: sql<number>`(
    SELECT COALESCE(SUM(oi.quantity), 0)::int FROM ${orderItems} oi
    WHERE oi.order_id = ${orders}.id
  )`,
  /**
   * The first few things in the order, for the list to show.
   *
   * ── Why the slug is resolved live and the rest is not ─────────────────────
   * Title, image and SKU come from the order's own snapshot, because an
   * invoice must say what was bought even after the product is renamed or
   * repriced. A *link*, though, is a pointer at the live catalogue — there
   * is nothing historical about it — so the slug is joined through the
   * variant at read time and comes back null when the product is no longer
   * live. A null slug renders as text rather than as a link that 404s.
   *
   * Four at most: the row shows thumbnails, and a bag of twenty would
   * otherwise push every other order off the screen. The count beside them
   * already says how many there are in total.
   */
  preview: sql<unknown>`(
    SELECT COALESCE(json_agg(t ORDER BY t.ord), '[]'::json) FROM (
      SELECT oi.product_title AS "title",
             oi.image_url     AS "imageUrl",
             oi.quantity      AS "quantity",
             p.slug           AS "slug",
             oi.created_at    AS "ord"
      FROM ${orderItems} oi
      LEFT JOIN ${productVariants} v
        ON v.id = oi.variant_id AND v.deleted_at IS NULL
      LEFT JOIN ${products} p
        ON p.id = v.product_id AND p.status = 'active' AND p.deleted_at IS NULL
      WHERE oi.order_id = ${orders}.id
      ORDER BY oi.created_at
      LIMIT 4
    ) t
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
    items: rows.map((r) => ({
      ...r,
      itemCount: Number(r.itemCount),
      preview: Array.isArray(r.preview) ? (r.preview as OrderPreviewItem[]) : [],
    })),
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
    /** Live catalogue slug, or null once the product is withdrawn. */
    productSlug: string | null;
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
      .select({
        productTitle: orderItems.productTitle,
        variantTitle: orderItems.variantTitle,
        sku: orderItems.sku,
        variantOptions: orderItems.variantOptions,
        imageUrl: orderItems.imageUrl,
        quantity: orderItems.quantity,
        unitPrice: orderItems.unitPrice,
        lineTotal: orderItems.lineTotal,
        /**
         * The live catalogue slug, so the line can link to the product.
         *
         * Joined rather than snapshotted: everything else on this row is
         * frozen at purchase because an invoice must say what was bought,
         * but a link points at the catalogue as it is now. Null when the
         * product has been withdrawn, and the line then renders as text
         * instead of a link that 404s.
         */
        productSlug: sql<string | null>`(
          SELECT p.slug FROM ${products} p
          JOIN ${productVariants} v ON v.product_id = p.id
          WHERE v.id = ${orderItems.variantId}
            AND v.deleted_at IS NULL
            AND p.status = 'active' AND p.deleted_at IS NULL
          LIMIT 1
        )`,
      })
      .from(orderItems)
      .where(eq(orderItems.orderId, order.id))
      .orderBy(orderItems.createdAt),
    d
      .select()
      .from(orderStatusHistory)
      .where(eq(orderStatusHistory.orderId, order.id))
      /*
       * Oldest first, with the id breaking ties.
       *
       * `created_at` has millisecond resolution and two transitions written
       * inside one transaction can share a value, which left the order of
       * those rows up to the planner. The screen marks the LAST row as where
       * the order is now, so an arbitrary tie-break there is a customer
       * being told the wrong thing. The id is a uuidv7 — time-ordered by
       * construction — so it decides consistently.
       */
      .orderBy(orderStatusHistory.createdAt, orderStatusHistory.id),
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
      productSlug: i.productSlug,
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
    fulfillmentStatus: order.fulfillmentStatus,
    currency: order.currency,
    grandTotal: toNumericString(order.grandTotal),
    itemCount: order.itemCount,
    preview: order.preview,
    placedAt: order.placedAt?.toISOString() ?? null,
    reservationExpiresAt: order.reservationExpiresAt?.toISOString() ?? null,
    createdAt: order.createdAt.toISOString(),
  };
}
