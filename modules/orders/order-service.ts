import { and, eq, sql } from 'drizzle-orm';
import { getDb } from '@/core/db/client';
import { withTransaction } from '@/core/db/transaction';
import { redeemCoupon, validateCoupon } from '@/modules/promotions/coupon-service';
import { AppError } from '@/core/errors/app-error';
import { orderNumber } from '@/core/ids';
import { log } from '@/core/observability/context';
import { add, toNumericString, zero, type Minor } from '@/core/money';
import { carts } from '@/modules/cart/schema';
import { orders, orderItems, orderStatusHistory } from './schema';
import {
  commitReservations,
  releaseReservations,
  reserveStock,
} from '@/modules/inventory/reservation-service';
import { resolvePrimaryWarehouseId } from '@/modules/inventory/availability';
import { getAddress, toAddressSnapshot } from '@/modules/identity/address-service';
import { recordAudit } from '@/modules/platform/audit-service';
import { assertOneCurrency, computeTotals, revalidateCartLines } from './checkout-service';
import {
  requireConfiguredCheckout,
  type CheckoutPolicy,
} from './checkout-config';
import type { Tx } from '@/core/db/client';
import { resolveCheckoutPolicy } from '@/modules/platform/store-settings';
import { bundleDiscountFor, readBundleOffer } from '@/modules/platform/bundle-offer';
import { beginFulfillment } from '@/modules/fulfillment/fulfillment-service';

/**
 * Order placement.
 *
 * This is the operation with the most ways to go wrong, so the ordering of
 * steps is deliberate and each step's failure mode is accounted for:
 *
 *   1. Load the cart and LOCK its rows (FOR UPDATE). A second tab mutating the
 *      cart mid-checkout blocks here instead of racing us.
 *   2. Re-read prices from the catalog. The cart's snapshot is advisory only;
 *      the client never dictates what it is charged.
 *   3. Reserve stock inside the same transaction. If any line is short, the
 *      whole transaction rolls back — no order, no partial holds.
 *   4. Insert the order, items and status history.
 *   5. Mark the cart converted.
 *
 * Everything above is one transaction, so a crash at any point leaves no order
 * and no orphaned reservation. Duplicate submissions are handled one layer up
 * by the idempotency wrapper, not here — retrying a rolled-back transaction is
 * a different problem from a user double-tapping "Pay".
 *
 * Payment is out of scope for this phase. The order is created `pending` /
 * `unpaid` with stock *held*, and `confirmOrderPayment` is the seam a payment
 * provider will call to commit the reservation.
 */

export type PlaceOrderInput = {
  /** Always from the verified session. Guests cannot place orders. */
  userId: string;
  /**
   * A checkout policy with the courier quote already resolved to an amount.
   *
   * Supplied by `checkout()`, which must do the quoting outside this
   * transaction. Server-side only: there is no request field that reaches
   * this, so a client cannot name its own delivery charge.
   */
  pricedPolicy?: CheckoutPolicy;
  /**
   * A discount code as the customer typed it.
   *
   * Only ever a code. The amount it is worth is decided server-side from the
   * coupon row, so this field cannot be used to name a price.
   */
  couponCode?: string;
  /** Must belong to `userId`; verified here, not trusted from the client. */
  addressId: string;
  email?: string | null;
  phone?: string | null;
  /**
   * Prices the client last displayed, keyed by variant, in minor units.
   *
   * Used ONLY to detect that what the customer saw has since changed. It is
   * never used to price anything — the charge always comes from the
   * catalogue. Supplying a low value here changes nothing except whether the
   * customer is asked to re-confirm.
   */
  acknowledgedPrices?: Record<string, number>;
};

export type PlacedOrder = {
  orderId: string;
  orderNumber: string;
  grandTotal: Minor;
  currency: string;
  status: string;
  paymentStatus: string;
  reservationGroupId: string;
  /**
   * ISO-8601, not a `Date`.
   *
   * This value is stored as the idempotent response for `orders.checkout`
   * and comes back from JSONB already parsed, so a `Date` here would be a
   * string on replay and a `Date` on the first call — the same field with
   * two types depending on how you got there. Serialising once, at
   * construction, makes both paths identical.
   */
  reservationExpiresAt: string;
};

/**
 * Places an order.
 *
 * ── One transaction, in this order, for these reasons ──────────────────────
 *   1. Resolve and LOCK the customer's active cart. A second tab mutating it
 *      mid-checkout blocks here rather than racing us.
 *   2. Verify the address belongs to this customer, and snapshot it.
 *   3. Revalidate every line against the live catalogue and live stock, with
 *      the cart rows locked. The cart's price snapshot is advisory; the
 *      charge comes from the catalogue.
 *   4. Reserve stock — `reserveStock` accepts our `tx` and runs inside it, so
 *      a later failure rolls the holds back with everything else. There is no
 *      window in which stock is held for an order that does not exist.
 *   5. Price the order from the CONFIGURED policy, refusing if it is not set.
 *   6. Insert order, items and status history.
 *   7. Mark the cart converted.
 *
 * A crash at any point leaves no order, no orphaned reservation and an intact
 * cart. Duplicate submissions are handled by the idempotency wrapper one
 * layer up — a rolled-back transaction and a double-tapped button are
 * different problems.
 *
 * ── Payment ────────────────────────────────────────────────────────────────
 * Out of scope. The order is created `pending` / `unpaid` with stock HELD but
 * not committed, and `reservationExpiresAt` bounds how long that lasts.
 * Nothing here marks anything paid.
 */
export async function placeOrder(input: PlaceOrderInput, tx: Tx): Promise<PlacedOrder> {
  const db = tx as unknown as ReturnType<typeof getDb>;

  /* ---------- 0. refuse before doing anything if pricing is unknown ---------- */
  // `pricedPolicy` is passed in by `checkout()`, which resolved any courier
  // quote *before* opening this transaction. Doing it here would hold a row
  // lock open across an HTTP call to the courier.
  const policy = input.pricedPolicy ?? (await resolveCheckoutPolicy(tx));
  requireConfiguredCheckout(policy);

  /* ---------- 1. lock the cart ---------- */
  const [cart] = await db
    .select()
    .from(carts)
    .where(and(eq(carts.userId, input.userId), eq(carts.status, 'active')))
    .for('update')
    .limit(1);

  if (!cart) throw AppError.validation('Your bag is empty.');

  /* ---------- 2. address, verified and snapshotted ---------- */
  const address = await getAddress(input.userId, input.addressId, tx);
  if (!address) throw AppError.notFound('address');
  const shippingAddress = toAddressSnapshot(address);

  /* ---------- 3. revalidate against live data, rows locked ---------- */
  const { lines, issues } = await revalidateCartLines(cart.id, tx, { lockRows: true });

  /*
   * Blocking issues are reported BEFORE the empty check.
   *
   * When every line has been withdrawn, `lines` is empty but the bag is not —
   * telling the customer "your bag is empty" would be both wrong and useless.
   * They need to know what became unavailable.
   */
  const blocking = issues.filter((i) => i.reason !== 'price_changed');
  if (blocking.length > 0) {
    throw AppError.conflict('Some items in your bag are no longer available.', {
      issues: blocking,
    });
  }

  if (lines.length === 0) throw AppError.validation('Your bag is empty.');

  /*
   * A price change needs the customer's acknowledgement. We will not charge a
   * different number than they were shown, in either direction, without
   * telling them.
   */
  const unacknowledged = issues
    .filter((i) => i.reason === 'price_changed')
    .filter((i) => input.acknowledgedPrices?.[i.variantId] !== i.currentPrice);

  if (unacknowledged.length > 0) {
    throw new AppError('PRECONDITION_FAILED', 'Prices changed since you reviewed your bag.', {
      details: { issues: unacknowledged },
    });
  }

  /* ---------- 4. reserve, inside this transaction ---------- */
  const warehouseId = await resolvePrimaryWarehouseId(tx);

  const reservation = await reserveStock(
    {
      lines: lines.map((l) => ({
        variantId: l.variantId,
        warehouseId,
        quantity: l.quantity,
      })),
      cartId: cart.id,
      userId: input.userId,
    },
    tx
  );

  if (!reservation.ok) throw reservation.error;

  /* ---------- 5. price from the configured policy ---------- */
  // Refuses before anything is written. `computeTotals` asserts this too, but
  // the order row reads `currency` separately from the totals it stores, so
  // the guard is stated here as well: a mixed bag must not reach the INSERT
  // under any path, because what it would persist is a `grand_total` summed
  // across currencies under a label taken from whichever line sorted first.
  const orderCurrency = assertOneCurrency(lines);

  /* ---------- 5b. the discount code, re-checked and claimed ---------- */
  // Re-validated here rather than trusted from the quote: the bag may have
  // changed since, the code may have been exhausted by someone else, and the
  // request carries only a code — never an amount. A client that could name
  // its own discount would be choosing what to pay.
  const subtotalNow = add(...lines.map((l) => l.lineSubtotal));
  const coupon = input.couponCode
    ? await validateCoupon(
        {
          code: input.couponCode,
          userId: input.userId,
          subtotal: subtotalNow,
          currency: orderCurrency ?? lines[0].currency,
        },
        tx
      )
    : null;

  if (coupon && !coupon.accepted) {
    // Refusing beats quietly charging full price: the customer saw a reduced
    // total and clicked a button that said that number.
    throw AppError.validation(coupon.message);
  }

  /**
   * The bundle is recomputed here rather than carried from the quote.
   *
   * A quote is a read; this is the write that charges someone. If the offer
   * ended between the two, the quote's number is stale, and honouring a
   * stale discount is the same class of mistake as honouring a stale price
   * — which is why the lines above are re-read too. Recomputing inside the
   * transaction means the discount applied is the offer that is live at the
   * moment the order exists.
   */
  const offer = await readBundleOffer(tx);
  const bundle = bundleDiscountFor(
    lines.map((l) => ({ unitPrice: l.unitPrice, quantity: l.quantity })),
    offer
  );

  const totals = computeTotals(
    lines,
    policy,
    coupon?.accepted ? { discount: coupon.discount, freeShipping: coupon.freeShipping } : undefined,
    bundle.discount as Minor
  );

  // Claimed inside this transaction, so an order that rolls back does not
  // consume a use — and a conditional UPDATE means two customers racing for
  // the last use of a limited code cannot both win.
  if (coupon?.accepted) {
    await redeemCoupon({ couponId: coupon.coupon.id, code: coupon.code }, tx);
  }

  /* ---------- 6. persist ---------- */
  const number = orderNumber();
  const [order] = await db
    .insert(orders)
    .values({
      orderNumber: number,
      userId: input.userId,
      email: input.email ?? null,
      phone: input.phone ?? (address.phone as string),
      status: 'pending',
      paymentStatus: 'unpaid',
      currency: orderCurrency ?? lines[0].currency,
      subtotal: totals.subtotal,
      discountTotal: totals.discountTotal,
      shippingTotal: totals.shippingTotal,
      taxTotal: totals.taxTotal,
      grandTotal: totals.grandTotal,
      couponCode: coupon?.accepted ? coupon.code : null,
      shippingAddress,
      reservationGroupId: reservation.value.reservationGroupId,
      reservationExpiresAt: reservation.value.expiresAt,
      placedAt: new Date(),
    })
    .returning();

  await db.insert(orderItems).values(
    lines.map((l) => ({
      orderId: order.id,
      variantId: l.variantId,
      // Every one of these is a SNAPSHOT. An invoice must stay true after the
      // catalogue is renamed, repriced, unpublished or deleted.
      productTitle: l.productTitle,
      variantTitle: l.variantTitle,
      sku: l.sku,
      variantOptions: l.options,
      imageUrl: l.imageUrl,
      quantity: l.quantity,
      unitPrice: l.unitPrice,
      lineSubtotal: l.lineSubtotal,
      lineDiscount: zero,
      lineTax: zero,
      lineTotal: l.lineSubtotal,
    }))
  );

  await db.insert(orderStatusHistory).values({
    orderId: order.id,
    fromStatus: null,
    toStatus: 'pending',
    note: 'Order placed. Awaiting payment.',
    actorUserId: input.userId,
  });

  /* ---------- 7. retire the cart ---------- */
  // Converted, not emptied: the lines are the record of what became this
  // order, and a converted cart can never be checked out again because every
  // lookup is scoped to `status = 'active'`. A new cart is created lazily on
  // the customer's next add.
  await db
    .update(carts)
    .set({ status: 'converted', version: sql`${carts.version} + 1`, updatedAt: new Date() })
    .where(eq(carts.id, cart.id));

  await recordAudit(
    {
      action: 'orders.order.placed',
      resourceType: 'order',
      resourceId: order.id,
      changes: {
        orderNumber: number,
        lines: lines.length,
        grandTotal: toNumericString(totals.grandTotal),
        currency: order.currency,
      },
      actorUserId: input.userId,
    },
    tx
  );

  log().info('order.placed', {
    orderId: order.id,
    orderNumber: number,
    lines: lines.length,
    reservationGroupId: reservation.value.reservationGroupId,
  });

  return {
    orderId: order.id,
    orderNumber: number,
    grandTotal: totals.grandTotal,
    currency: order.currency,
    status: order.status,
    paymentStatus: order.paymentStatus,
    reservationGroupId: reservation.value.reservationGroupId,
    reservationExpiresAt: reservation.value.expiresAt.toISOString(),
  };
}

/**
 * THE PAYMENT SEAM.
 *
 * The only path by which an order becomes paid and confirmed, and the single
 * function the future Razorpay phase will call once it has VERIFIED a payment
 * signature or webhook. It is deliberately not reachable from any admin
 * route: nobody marks an order paid by hand.
 */
export async function confirmOrderPayment(orderId: string, actorUserId?: string): Promise<void> {
  await withTransaction(
    async (tx) => {
      const db = tx as unknown as ReturnType<typeof getDb>;
      const [order] = await db
        .select()
        .from(orders)
        .where(eq(orders.id, orderId))
        .for('update')
        .limit(1);

      if (!order) throw AppError.notFound('Order');
      if (order.paymentStatus === 'paid') return; // Idempotent by state.
      if (order.status === 'cancelled') throw AppError.conflict('Order was cancelled.');
      if (!order.reservationGroupId) throw AppError.conflict('Order has no stock reservation.');

      await commitReservations(order.reservationGroupId, order.id, tx);

      await db
        .update(orders)
        .set({
          status: 'confirmed',
          paymentStatus: 'paid',
          // Stock is committed, not held; the expiry sweep must ignore it.
          reservationExpiresAt: null,
          version: sql`${orders.version} + 1`,
          updatedAt: new Date(),
        })
        .where(and(eq(orders.id, orderId), eq(orders.version, order.version)));

      await db.insert(orderStatusHistory).values({
        orderId,
        fromStatus: order.status,
        toStatus: 'confirmed',
        note: 'Payment captured; stock committed.',
        actorUserId: actorUserId ?? null,
      });

      /**
       * Admit it to fulfilment, in the same transaction.
       *
       * This is the only door into the shipping workflow, and it is on the
       * far side of a verified payment. Inside the transaction so an order
       * cannot end up paid but invisible to the people who have to pack it;
       * idempotent inside `beginFulfillment` so a repeated webhook — which
       * Razorpay sends freely — produces no second event.
       */
      await beginFulfillment(orderId, tx);
    },
    { name: 'orders.confirm' }
  );
}

export async function cancelOrder(orderId: string, reason: string, actorUserId?: string): Promise<void> {
  await withTransaction(
    async (tx) => {
      const db = tx as unknown as ReturnType<typeof getDb>;
      const [order] = await db
        .select()
        .from(orders)
        .where(eq(orders.id, orderId))
        .for('update')
        .limit(1);

      if (!order) throw AppError.notFound('Order');
      if (order.status === 'cancelled') return;
      if (['shipped', 'delivered'].includes(order.status)) {
        throw AppError.conflict('A dispatched order cannot be cancelled; raise a return instead.');
      }

      if (order.reservationGroupId && order.paymentStatus === 'unpaid') {
        await releaseReservations(order.reservationGroupId, 'reservation_release', tx);
      }

      await db
        .update(orders)
        .set({
          status: 'cancelled',
          cancelledAt: new Date(),
          // The hold is gone, so the row must leave the expiry index too.
          reservationExpiresAt: null,
          version: sql`${orders.version} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(orders.id, orderId));

      await db.insert(orderStatusHistory).values({
        orderId,
        fromStatus: order.status,
        toStatus: 'cancelled',
        note: reason,
        actorUserId: actorUserId ?? null,
      });

      await recordAudit(
        {
          action: 'orders.order.cancelled',
          resourceType: 'order',
          resourceId: orderId,
          changes: { from: order.status, reason, releasedStock: order.paymentStatus === 'unpaid' },
          actorUserId: actorUserId ?? null,
        },
        tx
      );
    },
    { name: 'orders.cancel' }
  );
}

/* ------------------------------------------------------------------ *
 *  Lifecycle
 * ------------------------------------------------------------------ */

/**
 * Allowed order-status transitions.
 *
 * `confirmed` is absent from every entry here on purpose: an order becomes
 * confirmed only through `confirmOrderPayment`, which is the payment
 * provider's seam. No administrative action can reach it, so no member of
 * staff can mark an unpaid order as paid by changing a dropdown.
 *
 * `returned` likewise belongs to the returns module, not to this transition
 * table.
 */
export const ADMIN_ORDER_TRANSITIONS: Record<string, readonly string[]> = {
  pending: ['cancelled'],
  confirmed: ['processing', 'cancelled'],
  processing: ['shipped', 'cancelled'],
  partially_shipped: ['shipped', 'cancelled'],
  shipped: ['delivered'],
  delivered: [],
  cancelled: [],
  returned: [],
};

export function assertAdminTransition(from: string, to: string): void {
  const allowed = ADMIN_ORDER_TRANSITIONS[from] ?? [];
  if (!allowed.includes(to)) {
    throw AppError.conflict(
      `An order cannot move from ${from} to ${to}.`,
      { from, to, allowed }
    );
  }
}

/**
 * Advances an order's fulfilment status on behalf of staff.
 *
 * Fulfilment only. Payment status is untouched — see the transition table.
 */
export async function advanceOrderStatus(
  orderId: string,
  toStatus: string,
  note: string,
  actorUserId: string
): Promise<{ orderId: string; status: string }> {
  return withTransaction(
    async (tx) => {
      const db = tx as unknown as ReturnType<typeof getDb>;
      const [order] = await db
        .select()
        .from(orders)
        .where(eq(orders.id, orderId))
        .for('update')
        .limit(1);

      if (!order) throw AppError.notFound('order');
      assertAdminTransition(order.status, toStatus);

      await db
        .update(orders)
        .set({
          status: toStatus as 'processing',
          version: sql`${orders.version} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(orders.id, orderId));

      await db.insert(orderStatusHistory).values({
        orderId,
        fromStatus: order.status,
        toStatus: toStatus as 'processing',
        note,
        actorUserId,
      });

      await recordAudit(
        {
          action: 'orders.order.status_changed',
          resourceType: 'order',
          resourceId: orderId,
          changes: { from: order.status, to: toStatus, note },
          actorUserId,
        },
        tx
      );

      log().info('order.status_changed', { orderId, from: order.status, to: toStatus });
      return { orderId, status: toStatus };
    },
    { name: 'orders.advanceStatus' }
  );
}

/**
 * Releases stock held by unpaid orders whose reservation has lapsed.
 *
 * ── Why orders are cancelled rather than left pending ──────────────────────
 * Once the hold is gone the order cannot be fulfilled at the stock it was
 * promised, so leaving it `pending` would show the customer an order that
 * will never ship. It is cancelled with a reason, and the history records it.
 *
 * ── Exactly-once release ───────────────────────────────────────────────────
 * Each order is claimed with `FOR UPDATE SKIP LOCKED`, so two workers never
 * take the same row. `releaseReservations` is itself idempotent — it only
 * acts on reservations still `held` — so even a retried batch cannot return
 * the same units twice. `reservation_expires_at` is cleared as the order is
 * cancelled, so the row leaves the index entirely.
 *
 * Bounded batches: an unbounded sweep would hold locks across every expired
 * order at once.
 */
export async function expireUnpaidOrders(
  limit = 100
): Promise<{ expired: number; releasedGroups: number }> {
  return withTransaction(
    async (tx) => {
      const db = tx as unknown as ReturnType<typeof getDb>;

      const due = await db
        .select({
          id: orders.id,
          status: orders.status,
          reservationGroupId: orders.reservationGroupId,
        })
        .from(orders)
        .where(
          and(
            eq(orders.status, 'pending'),
            eq(orders.paymentStatus, 'unpaid'),
            sql`${orders.reservationExpiresAt} IS NOT NULL`,
            sql`${orders.reservationExpiresAt} < now()`
          )
        )
        .for('update', { skipLocked: true })
        .limit(limit);

      let releasedGroups = 0;

      for (const order of due) {
        if (order.reservationGroupId) {
          await releaseReservations(order.reservationGroupId, 'reservation_expiry', tx);
          releasedGroups += 1;
        }

        await db
          .update(orders)
          .set({
            status: 'cancelled',
            cancelledAt: new Date(),
            reservationExpiresAt: null,
            version: sql`${orders.version} + 1`,
            updatedAt: new Date(),
          })
          .where(eq(orders.id, order.id));

        await db.insert(orderStatusHistory).values({
          orderId: order.id,
          fromStatus: order.status,
          toStatus: 'cancelled',
          note: 'Payment was not completed before the stock reservation expired.',
          actorUserId: null,
        });
      }

      if (due.length > 0) {
        log().warn('orders.expired_unpaid', { expired: due.length, releasedGroups });
      }

      return { expired: due.length, releasedGroups };
    },
    { name: 'orders.expireUnpaid' }
  );
}
