import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import {
  configuredCheckout,
  createCheckoutFixture,
  db,
  readInventory,
  resetDatabase,
  teardown,
} from '../helpers/db';
import { carts, orders, orderItems } from '@/core/db/schema';
import { checkout } from '@/modules/orders/checkout-service';
import { cancelOrder, confirmOrderPayment } from '@/modules/orders/order-service';

/**
 * Order placement.
 *
 * Rewritten for the Phase 6 API — the same behaviours as before are asserted,
 * plus the ones the old surface could not express. `placeOrder` now takes a
 * transaction and derives the cart, address, warehouse and every amount
 * itself, so the old test's hand-supplied `email`, `shippingAddress`,
 * `warehouseId` and 8% tax no longer exist to pass in.
 */

describe('order placement', () => {
  beforeEach(async () => {
    await resetDatabase();
  });
  afterAll(async () => {
    await teardown();
  });

  it('creates an order, reserves stock and converts the cart in one transaction', async () => {
    await configuredCheckout(async () => {
      const f = await createCheckoutFixture({ stock: 5, quantity: 2 });

      const { order } = await checkout(f.userId, { addressId: f.addressId }, randomUUID());

      expect(order.status).toBe('pending');
      expect(order.paymentStatus).toBe('unpaid');
      expect(order.orderNumber).toMatch(/^AO-/);

      // Stock is HELD, not deducted: an unpaid order has not shipped.
      const inv = await readInventory(f.variantId, f.warehouseId);
      expect(inv.onHand).toBe(5);
      expect(inv.reserved).toBe(2);

      const [cart] = await db().select().from(carts).where(eq(carts.id, f.cartId));
      expect(cart.status).toBe('converted');

      const items = await db()
        .select()
        .from(orderItems)
        .where(eq(orderItems.orderId, order.orderId));
      expect(items).toHaveLength(1);
      expect(items[0].quantity).toBe(2);
    });
  });

  it('leaves no order and no reservation when stock is insufficient', async () => {
    await configuredCheckout(async () => {
      const f = await createCheckoutFixture({ stock: 1, quantity: 3 });

      await expect(
        checkout(f.userId, { addressId: f.addressId }, randomUUID())
      ).rejects.toThrow();

      expect(await db().select().from(orders)).toHaveLength(0);

      const inv = await readInventory(f.variantId, f.warehouseId);
      expect(inv.reserved).toBe(0);

      // The cart survives a failed checkout.
      const [cart] = await db().select().from(carts).where(eq(carts.id, f.cartId));
      expect(cart.status).toBe('active');
    });
  });

  it('refuses to use an address belonging to another customer', async () => {
    await configuredCheckout(async () => {
      const mine = await createCheckoutFixture({ stock: 5, quantity: 1 });
      const theirs = await createCheckoutFixture({ stock: 5, quantity: 1 });

      await expect(
        checkout(mine.userId, { addressId: theirs.addressId }, randomUUID())
      ).rejects.toThrow(/not found|address/i);

      expect(await db().select().from(orders)).toHaveLength(0);
    });
  });

  it('refuses when the catalog price moved and the change was not acknowledged', async () => {
    await configuredCheckout(async () => {
      const f = await createCheckoutFixture({ stock: 5, quantity: 1 });
      await f.setVariantPrice('250.00');

      await expect(
        checkout(f.userId, { addressId: f.addressId }, randomUUID())
      ).rejects.toThrow(/Prices changed/i);

      expect(await db().select().from(orders)).toHaveLength(0);
    });
  });

  it('proceeds once the customer acknowledges the new price, and charges it', async () => {
    await configuredCheckout(async () => {
      const f = await createCheckoutFixture({ stock: 5, quantity: 1 });
      await f.setVariantPrice('250.00');

      const { order } = await checkout(
        f.userId,
        { addressId: f.addressId, acknowledgedPrices: { [f.variantId]: 25_000 } },
        randomUUID()
      );

      // Charged the live price, not the cart's snapshot.
      expect(Number(order.grandTotal)).toBe(25_000);
    });
  });

  it('creates exactly one order when the same checkout is submitted twice', async () => {
    await configuredCheckout(async () => {
      const f = await createCheckoutFixture({ stock: 5, quantity: 1 });
      const key = randomUUID();

      const first = await checkout(f.userId, { addressId: f.addressId }, key);
      const second = await checkout(f.userId, { addressId: f.addressId }, key);

      expect(first.replayed).toBe(false);
      expect(second.replayed).toBe(true);
      expect(second.order.orderNumber).toBe(first.order.orderNumber);

      expect(await db().select().from(orders)).toHaveLength(1);

      // And exactly one reservation, not two.
      const inv = await readInventory(f.variantId, f.warehouseId);
      expect(inv.reserved).toBe(1);
    });
  });

  it('commits stock on payment confirmation and is safe to confirm twice', async () => {
    await configuredCheckout(async () => {
      const f = await createCheckoutFixture({ stock: 5, quantity: 2 });
      const { order } = await checkout(f.userId, { addressId: f.addressId }, randomUUID());

      await confirmOrderPayment(order.orderId);
      await confirmOrderPayment(order.orderId);

      // Committed: on-hand drops and the hold is gone.
      const inv = await readInventory(f.variantId, f.warehouseId);
      expect(inv.onHand).toBe(3);
      expect(inv.reserved).toBe(0);

      const [row] = await db().select().from(orders).where(eq(orders.id, order.orderId));
      expect(row.paymentStatus).toBe('paid');
      expect(row.status).toBe('confirmed');
      // No longer eligible for the expiry sweep.
      expect(row.reservationExpiresAt).toBeNull();
    });
  });

  it('returns held stock when an unpaid order is cancelled', async () => {
    await configuredCheckout(async () => {
      const f = await createCheckoutFixture({ stock: 5, quantity: 2 });
      const { order } = await checkout(f.userId, { addressId: f.addressId }, randomUUID());

      await cancelOrder(order.orderId, 'Customer changed their mind.');

      const inv = await readInventory(f.variantId, f.warehouseId);
      expect(inv.onHand).toBe(5);
      expect(inv.reserved).toBe(0);

      const [row] = await db().select().from(orders).where(eq(orders.id, order.orderId));
      expect(row.status).toBe('cancelled');
      expect(row.reservationExpiresAt).toBeNull();
    });
  });
});
