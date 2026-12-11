import { and, eq, inArray, sql } from 'drizzle-orm';
import { getDb } from '@/core/db/client';
import { withTransaction } from '@/core/db/transaction';
import { AppError } from '@/core/errors/app-error';
import { orderNumber } from '@/core/ids';
import { log } from '@/core/observability/context';
import { add, allocate, multiplyByQuantity, percentOf, subtract, zero, type Minor } from '@/core/money';
import { carts, cartItems } from '@/modules/cart/schema';
import { productVariants, products } from '@/modules/catalog/schema';
import { orders, orderItems, orderStatusHistory } from './schema';
import { commitReservations, releaseReservations, reserveStock } from '@/modules/inventory/reservation-service';
import { enqueue } from '@/core/jobs/queue';
import { JOB_TYPES } from '@/core/jobs/types';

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
  cartId: string;
  userId?: string;
  email: string;
  shippingAddress: Record<string, unknown>;
  billingAddress?: Record<string, unknown>;
  warehouseId: string;
  /** Prices the client last displayed, keyed by variant. Used to detect drift. */
  expectedUnitPrices?: Record<string, number>;
  couponCode?: string;
  shippingTotal?: Minor;
  taxBps?: number;
};

export type PlacedOrder = {
  orderId: string;
  orderNumber: string;
  grandTotal: number;
  currency: string;
  status: string;
  reservationGroupId: string;
};

const DEFAULT_TAX_BPS = 800; // 8% — a placeholder until the tax module lands.

export async function placeOrder(input: PlaceOrderInput): Promise<PlacedOrder> {
  return withTransaction(
    async (tx) => {
      const db = tx as unknown as ReturnType<typeof getDb>;

      /* ---------- 1. lock the cart ---------- */
      const [cart] = await db
        .select()
        .from(carts)
        .where(eq(carts.id, input.cartId))
        .for('update')
        .limit(1);

      if (!cart) throw AppError.notFound('Cart');
      if (cart.status !== 'active') {
        throw AppError.conflict('This cart has already been checked out.', { status: cart.status });
      }
      if (input.userId && cart.userId && cart.userId !== input.userId) {
        // Never let one customer check out another's cart.
        throw AppError.notFound('Cart');
      }

      const lines = await db
        .select()
        .from(cartItems)
        .where(eq(cartItems.cartId, cart.id))
        .for('update');

      if (lines.length === 0) throw AppError.validation('Cart is empty');

      /* ---------- 2. re-read authoritative prices ---------- */
      const variantIds = lines.map((l) => l.variantId);
      const catalogRows = await db
        .select({
          variantId: productVariants.id,
          sellerId: productVariants.sellerId,
          sku: productVariants.sku,
          price: productVariants.price,
          currency: productVariants.currency,
          isActive: productVariants.isActive,
          variantTitle: productVariants.title,
          productTitle: products.title,
          productStatus: products.status,
        })
        .from(productVariants)
        .innerJoin(products, eq(products.id, productVariants.productId))
        .where(inArray(productVariants.id, variantIds));

      const catalog = new Map(catalogRows.map((r) => [r.variantId, r]));

      const priceChanges: { variantId: string; was: number; now: number }[] = [];
      const unavailable: string[] = [];

      for (const line of lines) {
        const v = catalog.get(line.variantId);
        if (!v || !v.isActive || v.productStatus !== 'active') {
          unavailable.push(line.variantId);
          continue;
        }
        const expected = input.expectedUnitPrices?.[line.variantId];
        if (expected !== undefined && expected !== v.price) {
          priceChanges.push({ variantId: line.variantId, was: expected, now: v.price });
        }
      }

      if (unavailable.length > 0) {
        throw AppError.conflict('Some items are no longer available.', { variantIds: unavailable });
      }
      if (priceChanges.length > 0) {
        // Surfaced to the UI so the customer can re-confirm. We do not silently
        // charge a different amount than was displayed.
        throw new AppError('PRECONDITION_FAILED', 'Prices changed since you last viewed your cart.', {
          details: { priceChanges },
        });
      }

      /* ---------- 3. reserve stock atomically ---------- */
      const reservation = await reserveStock(
        {
          lines: lines.map((l) => ({
            variantId: l.variantId,
            warehouseId: input.warehouseId,
            quantity: l.quantity,
          })),
          cartId: cart.id,
          userId: input.userId,
        },
        tx
      );

      if (!reservation.ok) throw reservation.error;

      /* ---------- 4. compute totals in integer minor units ---------- */
      const computed = lines.map((line) => {
        const v = catalog.get(line.variantId)!;
        const lineSubtotal = multiplyByQuantity(v.price, line.quantity);
        return { line, v, lineSubtotal };
      });

      const subtotal = add(...computed.map((c) => c.lineSubtotal));
      const discountTotal = zero; // Coupon engine lands in the promotions phase.
      const shippingTotal = input.shippingTotal ?? zero;

      // Order-level discount is apportioned across lines by value so that
      // per-line tax and future partial refunds stay exact.
      const discountShares = discountTotal > 0
        ? allocate(discountTotal, computed.map((c) => c.lineSubtotal))
        : computed.map(() => zero);

      const taxBps = input.taxBps ?? DEFAULT_TAX_BPS;
      const lineTaxes = computed.map((c, i) =>
        percentOf(subtract(c.lineSubtotal, discountShares[i]), taxBps)
      );
      const taxTotal = add(...lineTaxes);
      const grandTotal = add(subtract(subtotal, discountTotal), shippingTotal, taxTotal);

      /* ---------- 5. persist ---------- */
      const number = orderNumber();
      const [order] = await db
        .insert(orders)
        .values({
          orderNumber: number,
          userId: input.userId ?? null,
          email: input.email,
          status: 'pending',
          paymentStatus: 'unpaid',
          currency: cart.currency,
          subtotal,
          discountTotal,
          shippingTotal,
          taxTotal,
          grandTotal,
          couponCode: input.couponCode ?? null,
          shippingAddress: input.shippingAddress,
          billingAddress: input.billingAddress ?? null,
          reservationGroupId: reservation.value.reservationGroupId,
          placedAt: new Date(),
        })
        .returning({ id: orders.id, orderNumber: orders.orderNumber });

      await db.insert(orderItems).values(
        computed.map((c, i) => ({
          orderId: order.id,
          sellerId: c.v.sellerId,
          variantId: c.line.variantId,
          productTitle: c.v.productTitle,
          variantTitle: c.v.variantTitle,
          sku: c.v.sku,
          quantity: c.line.quantity,
          unitPrice: c.v.price,
          lineSubtotal: c.lineSubtotal,
          lineDiscount: discountShares[i],
          lineTax: lineTaxes[i],
          lineTotal: add(subtract(c.lineSubtotal, discountShares[i]), lineTaxes[i]),
        }))
      );

      await db.insert(orderStatusHistory).values({
        orderId: order.id,
        fromStatus: null,
        toStatus: 'pending',
        note: 'Order created; stock reserved pending payment.',
        actorUserId: input.userId ?? null,
      });

      await db
        .update(carts)
        .set({ status: 'converted', version: sql`${carts.version} + 1` })
        .where(eq(carts.id, cart.id));

      // Enqueued inside the transaction: if the order rolls back, so does the
      // job. A transactional outbox in all but name.
      await enqueue(
        JOB_TYPES.EXPIRE_RESERVATIONS,
        { batchSize: 200 },
        { runAt: reservation.value.expiresAt, uniqueKey: `expire:${reservation.value.reservationGroupId}` },
        tx
      );

      log().info('order.placed', {
        orderId: order.id,
        orderNumber: number,
        lines: lines.length,
        grandTotal,
      });

      return {
        orderId: order.id,
        orderNumber: order.orderNumber,
        grandTotal,
        currency: cart.currency,
        status: 'pending',
        reservationGroupId: reservation.value.reservationGroupId,
      };
    },
    { name: 'orders.place' }
  );
}

/**
 * Seam for the payment phase. Commits the held stock and advances the order.
 * Kept here, not in a route handler, so the state machine has one owner.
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
          version: sql`${orders.version} + 1`,
        })
        .where(and(eq(orders.id, orderId), eq(orders.version, order.version)));

      await db.insert(orderStatusHistory).values({
        orderId,
        fromStatus: order.status,
        toStatus: 'confirmed',
        note: 'Payment captured; stock committed.',
        actorUserId: actorUserId ?? null,
      });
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
        .set({ status: 'cancelled', cancelledAt: new Date(), version: sql`${orders.version} + 1` })
        .where(eq(orders.id, orderId));

      await db.insert(orderStatusHistory).values({
        orderId,
        fromStatus: order.status,
        toStatus: 'cancelled',
        note: reason,
        actorUserId: actorUserId ?? null,
      });
    },
    { name: 'orders.cancel' }
  );
}
