import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import {
  configuredCheckout,
  unconfiguredCheckout,
  createCheckoutFixture,
  db,
  ensureRoles,
  readBalance,
  readInventory,
  readMovements,
  resetDatabase,
  teardown,
} from '../helpers/db';
import { checkout, computeTotals, quoteCheckout } from '@/modules/orders/checkout-service';
import { getCheckoutPolicy } from '@/modules/orders/checkout-config';
import { expireUnpaidOrders } from '@/modules/orders/order-service';
import { orders, orderItems } from '@/modules/orders/schema';
import { cartItems, carts } from '@/modules/cart/schema';
import { productVariants, products } from '@/modules/catalog/schema';
import { idempotencyRecords } from '@/modules/platform/schema';
import { inventoryReservations } from '@/modules/inventory/schema';

beforeAll(ensureRoles);
beforeEach(resetDatabase);
afterAll(teardown);

/* ------------------------------------------------------------------ *
 *  Pricing configuration gate
 * ------------------------------------------------------------------ */

describe('shipping and tax configuration', () => {
  it('is unconfigured by default and names what is missing', () => {
    const policy = getCheckoutPolicy({} as unknown as NodeJS.ProcessEnv);

    expect(policy.configured).toBe(false);
    expect(policy.missing.join(' ')).toMatch(/Shipping policy is not set/i);
    expect(policy.missing.join(' ')).toMatch(/Tax policy is not set/i);
  });

  it('refuses to compute totals while unconfigured, rather than returning zero', () => {
    const policy = getCheckoutPolicy({} as unknown as NodeJS.ProcessEnv);
    expect(() => computeTotals([], policy)).toThrow(/not available yet/i);
  });

  it('treats a flat shipping mode with no amount as unconfigured', () => {
    const policy = getCheckoutPolicy({ CHECKOUT_SHIPPING_MODE: 'flat' } as unknown as NodeJS.ProcessEnv);
    expect(policy.configured).toBe(false);
    expect(policy.missing.join(' ')).toMatch(/CHECKOUT_SHIPPING_FLAT_MINOR/);
  });

  it('treats an exclusive tax mode with no rate as unconfigured', () => {
    const policy = getCheckoutPolicy({
      CHECKOUT_SHIPPING_MODE: 'free',
      CHECKOUT_TAX_MODE: 'exclusive',
    } as unknown as NodeJS.ProcessEnv);
    expect(policy.configured).toBe(false);
    expect(policy.missing.join(' ')).toMatch(/CHECKOUT_TAX_BPS/);
  });

  it('blocks placement entirely while unconfigured', async () => {
    await unconfiguredCheckout(async () => {
      const f = await createCheckoutFixture({ stock: 5, quantity: 1 });

      await expect(
        checkout(f.userId, { addressId: f.addressId }, randomUUID())
      ).rejects.toThrow(/not available yet/i);

      expect(await db().select().from(orders)).toHaveLength(0);
      // And no stock was held by the attempt.
      expect((await readInventory(f.variantId, f.warehouseId)).reserved).toBe(0);
    });
  });

  it('returns a quote with no totals at all while unconfigured', async () => {
    await unconfiguredCheckout(async () => {
      const f = await createCheckoutFixture({ stock: 5, quantity: 1 });
      const quote = await quoteCheckout(f.userId);

      expect(quote.policy.configured).toBe(false);
      expect(quote.placeable).toBe(false);
      // The lines are real; only the pricing is withheld.
      expect(quote.lines).toHaveLength(1);
    });
  });

  it('adds flat shipping when the business has configured it', async () => {
    await configuredCheckout(
      async () => {
        const f = await createCheckoutFixture({ stock: 5, quantity: 2, price: '100.00' });
        const quote = await quoteCheckout(f.userId);

        expect(Number(quote.subtotal)).toBe(20_000);
        expect(Number(quote.shippingTotal)).toBe(4_900);
        expect(Number(quote.grandTotal)).toBe(24_900);
      },
      { shipping: 'flat', shippingFlat: '4900', tax: 'none' }
    );
  });

  it('adds exclusive tax on top of the subtotal', async () => {
    await configuredCheckout(
      async () => {
        const f = await createCheckoutFixture({ stock: 5, quantity: 1, price: '100.00' });
        const quote = await quoteCheckout(f.userId);

        // 10000 minor + 18% = 11800
        expect(Number(quote.taxTotal)).toBe(1_800);
        expect(Number(quote.grandTotal)).toBe(11_800);
      },
      { shipping: 'free', tax: 'exclusive', taxBps: '1800' }
    );
  });

  it('records inclusive tax without adding it to the total', async () => {
    await configuredCheckout(
      async () => {
        const f = await createCheckoutFixture({ stock: 5, quantity: 1, price: '118.00' });
        const quote = await quoteCheckout(f.userId);

        // Tax is already inside 11800: 11800 - 11800/1.18 = 1800.
        expect(Number(quote.taxTotal)).toBe(1_800);
        expect(Number(quote.grandTotal)).toBe(11_800);
      },
      { shipping: 'free', tax: 'inclusive', taxBps: '1800' }
    );
  });
});

/* ------------------------------------------------------------------ *
 *  Revalidation
 * ------------------------------------------------------------------ */

describe('checkout revalidation', () => {
  it('refuses an empty bag', async () => {
    await configuredCheckout(async () => {
      const f = await createCheckoutFixture({ stock: 5, quantity: 1 });
      await db().delete(cartItems).where(eq(cartItems.cartId, f.cartId));

      await expect(
        checkout(f.userId, { addressId: f.addressId }, randomUUID())
      ).rejects.toThrow(/empty/i);
    });
  });

  it('refuses when a customer has no active cart at all', async () => {
    await configuredCheckout(async () => {
      const f = await createCheckoutFixture({ stock: 5, quantity: 1 });
      await db().update(carts).set({ status: 'abandoned' }).where(eq(carts.id, f.cartId));

      await expect(quoteCheckout(f.userId)).rejects.toThrow(/empty/i);
    });
  });

  it('reports an unpublished product and refuses placement', async () => {
    await configuredCheckout(async () => {
      const f = await createCheckoutFixture({ stock: 5, quantity: 1 });
      await db().update(products).set({ status: 'draft' }).where(eq(products.id, f.productId));

      const quote = await quoteCheckout(f.userId);
      expect(quote.issues[0].reason).toBe('withdrawn');
      expect(quote.placeable).toBe(false);

      await expect(
        checkout(f.userId, { addressId: f.addressId }, randomUUID())
      ).rejects.toThrow(/no longer available/i);
    });
  });

  it('reports a deactivated variant and refuses placement', async () => {
    await configuredCheckout(async () => {
      const f = await createCheckoutFixture({ stock: 5, quantity: 1 });
      await db()
        .update(productVariants)
        .set({ isActive: false })
        .where(eq(productVariants.id, f.variantId));

      await expect(
        checkout(f.userId, { addressId: f.addressId }, randomUUID())
      ).rejects.toThrow(/no longer available/i);
    });
  });

  it('refuses an untracked variant — unknown stock is not availability', async () => {
    await configuredCheckout(async () => {
      const f = await createCheckoutFixture({ stock: 5, quantity: 1 });
      const { inventory } = await import('@/modules/inventory/schema');
      const { inventoryMovements } = await import('@/modules/inventory/schema');
      await db().delete(inventoryMovements);
      await db().delete(inventory);

      const quote = await quoteCheckout(f.userId);
      expect(quote.issues[0].reason).toBe('untracked');

      await expect(
        checkout(f.userId, { addressId: f.addressId }, randomUUID())
      ).rejects.toThrow();
    });
  });

  it('reports insufficient stock with the real figure', async () => {
    await configuredCheckout(async () => {
      const f = await createCheckoutFixture({ stock: 2, quantity: 5 });
      const quote = await quoteCheckout(f.userId);

      expect(quote.issues[0]).toMatchObject({
        reason: 'insufficient_stock',
        available: 2,
        requested: 5,
      });
    });
  });

  it('refuses an address that is not the caller own', async () => {
    await configuredCheckout(async () => {
      const mine = await createCheckoutFixture({ stock: 5, quantity: 1 });
      const theirs = await createCheckoutFixture({ stock: 5, quantity: 1 });

      await expect(quoteCheckout(mine.userId, { addressId: theirs.addressId })).rejects.toThrow(
        /not found|address/i
      );
    });
  });

  it('prices from the catalogue, ignoring the cart snapshot entirely', async () => {
    await configuredCheckout(async () => {
      const f = await createCheckoutFixture({ stock: 5, quantity: 1, price: '100.00' });

      // Tamper with the stored snapshot as a client never could, to prove the
      // snapshot is not what gets charged.
      const { fromNumericString } = await import('@/core/money');
      await db()
        .update(cartItems)
        .set({ unitPriceSnapshot: fromNumericString('1.00') })
        .where(eq(cartItems.cartId, f.cartId));

      const quote = await quoteCheckout(f.userId);
      expect(Number(quote.lines[0].unitPrice)).toBe(10_000);
      expect(Number(quote.subtotal)).toBe(10_000);
    });
  });
});

/* ------------------------------------------------------------------ *
 *  Reservation integration
 * ------------------------------------------------------------------ */

describe('reservation and order atomicity', () => {
  it('holds stock without deducting it', async () => {
    await configuredCheckout(async () => {
      const f = await createCheckoutFixture({ stock: 10, quantity: 3 });
      await checkout(f.userId, { addressId: f.addressId }, randomUUID());

      const inv = await readInventory(f.variantId, f.warehouseId);
      expect(inv.onHand).toBe(10);
      expect(inv.reserved).toBe(3);
    });
  });

  it('writes a reservation_hold movement and no stock movement of its own', async () => {
    await configuredCheckout(async () => {
      const f = await createCheckoutFixture({ stock: 10, quantity: 2 });
      await checkout(f.userId, { addressId: f.addressId }, randomUUID());

      const reasons = (await readMovements(f.variantId)).map((m) => m.reason);
      expect(reasons).toEqual(['receipt', 'reservation_hold']);
    });
  });

  it('lets only one of two concurrent checkouts take the final unit', async () => {
    await configuredCheckout(async () => {
      const a = await createCheckoutFixture({ stock: 1, quantity: 1 });

      // A second customer with their own cart on the SAME variant.
      const { users, addresses } = await import('@/modules/identity/schema');
      const [user2] = await db()
        .insert(users)
        .values({ email: `rival-${randomUUID()}@test.local`, status: 'active' })
        .returning({ id: users.id });
      const [addr2] = await db()
        .insert(addresses)
        .values({
          userId: user2.id, fullName: 'Rival', phone: '+919876543211',
          line1: '1 Road', city: 'Mumbai', state: 'Maharashtra',
          postalCode: '400001', countryCode: 'IN', isDefault: true,
        })
        .returning({ id: addresses.id });
      const [cart2] = await db()
        .insert(carts)
        .values({ userId: user2.id, status: 'active', currency: 'INR' })
        .returning({ id: carts.id });
      const [variant] = await db()
        .select({ price: productVariants.price })
        .from(productVariants)
        .where(eq(productVariants.id, a.variantId));
      await db().insert(cartItems).values({
        cartId: cart2.id, variantId: a.variantId, quantity: 1,
        unitPriceSnapshot: variant.price, currency: 'INR',
      });

      const results = await Promise.allSettled([
        checkout(a.userId, { addressId: a.addressId }, randomUUID()),
        checkout(user2.id, { addressId: addr2.id }, randomUUID()),
      ]);

      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);

      // Never oversold: reserved can never exceed on-hand.
      const inv = await readInventory(a.variantId, a.warehouseId);
      expect(inv.reserved).toBe(1);
      expect(inv.reserved).toBeLessThanOrEqual(inv.onHand);
      expect(await db().select().from(orders)).toHaveLength(1);
    });
  });

  it('rolls back the reservation when order creation fails', async () => {
    await configuredCheckout(async () => {
      const f = await createCheckoutFixture({ stock: 5, quantity: 1 });

      // An address that does not belong to the customer fails AFTER the cart
      // is locked but BEFORE anything is persisted.
      await expect(
        checkout(f.userId, { addressId: randomUUID() }, randomUUID())
      ).rejects.toThrow();

      expect((await readInventory(f.variantId, f.warehouseId)).reserved).toBe(0);
      expect(await db().select().from(inventoryReservations)).toHaveLength(0);
      expect(await db().select().from(orders)).toHaveLength(0);
    });
  });

  it('records the reservation group and expiry on the order', async () => {
    await configuredCheckout(async () => {
      const f = await createCheckoutFixture({ stock: 5, quantity: 1 });
      const { order } = await checkout(f.userId, { addressId: f.addressId }, randomUUID());

      const [row] = await db().select().from(orders).where(eq(orders.id, order.orderId));
      expect(row.reservationGroupId).toBe(order.reservationGroupId);
      expect(row.reservationExpiresAt).not.toBeNull();
      expect(row.reservationExpiresAt!.getTime()).toBeGreaterThan(Date.now());
    });
  });
});

/* ------------------------------------------------------------------ *
 *  Idempotency
 * ------------------------------------------------------------------ */

describe('order idempotency', () => {
  it('replays the original order for the same key and payload', async () => {
    await configuredCheckout(async () => {
      const f = await createCheckoutFixture({ stock: 5, quantity: 1 });
      const key = randomUUID();

      const a = await checkout(f.userId, { addressId: f.addressId }, key);
      const b = await checkout(f.userId, { addressId: f.addressId }, key);

      expect(b.replayed).toBe(true);
      expect(b.order.orderNumber).toBe(a.order.orderNumber);
      expect(await db().select().from(orders)).toHaveLength(1);
    });
  });

  it('rejects the same key with a different payload', async () => {
    await configuredCheckout(async () => {
      const f = await createCheckoutFixture({ stock: 5, quantity: 1 });
      const key = randomUUID();
      await checkout(f.userId, { addressId: f.addressId }, key);

      // A second address for the same customer: same key, different payload.
      const { addresses } = await import('@/modules/identity/schema');
      const [other] = await db()
        .insert(addresses)
        .values({
          userId: f.userId, fullName: 'Second', phone: '+919876543212',
          line1: '2 Road', city: 'Pune', state: 'Maharashtra',
          postalCode: '411001', countryCode: 'IN',
        })
        .returning({ id: addresses.id });

      await expect(
        checkout(f.userId, { addressId: other.id }, key)
      ).rejects.toThrow(/different request/i);
    });
  });

  it('creates exactly one order under concurrent duplicate submissions', async () => {
    await configuredCheckout(async () => {
      const f = await createCheckoutFixture({ stock: 10, quantity: 1 });
      const key = randomUUID();

      await Promise.allSettled([
        checkout(f.userId, { addressId: f.addressId }, key),
        checkout(f.userId, { addressId: f.addressId }, key),
        checkout(f.userId, { addressId: f.addressId }, key),
      ]);

      expect(await db().select().from(orders)).toHaveLength(1);
      // One reservation, not three.
      expect((await readInventory(f.variantId, f.warehouseId)).reserved).toBe(1);
    });
  });

  it('leaves no idempotency record when the order fails', async () => {
    await configuredCheckout(async () => {
      const f = await createCheckoutFixture({ stock: 1, quantity: 5 });

      await checkout(f.userId, { addressId: f.addressId }, randomUUID()).catch(() => undefined);

      expect(await db().select().from(idempotencyRecords)).toHaveLength(0);
      expect(await db().select().from(orders)).toHaveLength(0);
    });
  });

  it('isolates one customer key from another', async () => {
    await configuredCheckout(async () => {
      const a = await createCheckoutFixture({ stock: 5, quantity: 1 });
      const b = await createCheckoutFixture({ stock: 5, quantity: 1 });
      const shared = 'the-same-operation-key';

      const first = await checkout(a.userId, { addressId: a.addressId }, shared);
      const second = await checkout(b.userId, { addressId: b.addressId }, shared);

      expect(second.replayed).toBe(false);
      expect(second.order.orderNumber).not.toBe(first.order.orderNumber);
      expect(await db().select().from(orders)).toHaveLength(2);
    });
  });
});

/* ------------------------------------------------------------------ *
 *  Snapshots
 * ------------------------------------------------------------------ */

describe('order snapshots stay true', () => {
  it('keeps product title, SKU, options and price after the catalogue changes', async () => {
    await configuredCheckout(async () => {
      const f = await createCheckoutFixture({ stock: 5, quantity: 1, price: '100.00' });
      const { order } = await checkout(f.userId, { addressId: f.addressId }, randomUUID());

      const [before] = await db()
        .select()
        .from(orderItems)
        .where(eq(orderItems.orderId, order.orderId));

      // Rename, reprice and unpublish the product afterwards.
      await db()
        .update(products)
        .set({ title: 'Renamed Entirely', status: 'draft' })
        .where(eq(products.id, f.productId));
      await f.setVariantPrice('999.00');

      const [after] = await db()
        .select()
        .from(orderItems)
        .where(eq(orderItems.orderId, order.orderId));

      expect(after.productTitle).toBe(before.productTitle);
      expect(after.productTitle).not.toBe('Renamed Entirely');
      expect(Number(after.unitPrice)).toBe(10_000);
      expect(after.sku).toBe(before.sku);
      expect(after.variantOptions).toEqual(before.variantOptions);
    });
  });

  it('keeps the delivery address after the saved address is edited or deleted', async () => {
    await configuredCheckout(async () => {
      const f = await createCheckoutFixture({ stock: 5, quantity: 1 });
      const { order } = await checkout(f.userId, { addressId: f.addressId }, randomUUID());

      const [placed] = await db().select().from(orders).where(eq(orders.id, order.orderId));
      const snapshot = placed.shippingAddress as { city: string; line1: string };

      const { updateAddress, deleteAddress } = await import(
        '@/modules/identity/address-service'
      );
      await updateAddress(f.userId, f.addressId, { line1: '99 Completely Different', city: 'Delhi' });
      await deleteAddress(f.userId, f.addressId);

      const [after] = await db().select().from(orders).where(eq(orders.id, order.orderId));
      expect(after.shippingAddress).toEqual(snapshot);
      expect((after.shippingAddress as { city: string }).city).toBe('Mumbai');
    });
  });
});

/* ------------------------------------------------------------------ *
 *  Cart behaviour
 * ------------------------------------------------------------------ */

describe('cart behaviour around checkout', () => {
  it('converts the cart so it cannot be checked out twice', async () => {
    await configuredCheckout(async () => {
      const f = await createCheckoutFixture({ stock: 10, quantity: 1 });
      await checkout(f.userId, { addressId: f.addressId }, randomUUID());

      // A new key is a new action, but there is no active cart to order from.
      await expect(
        checkout(f.userId, { addressId: f.addressId }, randomUUID())
      ).rejects.toThrow(/empty/i);
    });
  });

  it('leaves the cart intact when checkout fails', async () => {
    await configuredCheckout(async () => {
      const f = await createCheckoutFixture({ stock: 1, quantity: 5 });

      await checkout(f.userId, { addressId: f.addressId }, randomUUID()).catch(() => undefined);

      const [cart] = await db().select().from(carts).where(eq(carts.id, f.cartId));
      expect(cart.status).toBe('active');
      expect(await db().select().from(cartItems).where(eq(cartItems.cartId, f.cartId)))
        .toHaveLength(1);
    });
  });
});

/* ------------------------------------------------------------------ *
 *  Expiry
 * ------------------------------------------------------------------ */

describe('unpaid order expiry', () => {
  async function expiredOrder() {
    const f = await createCheckoutFixture({ stock: 5, quantity: 2 });
    const { order } = await checkout(f.userId, { addressId: f.addressId }, randomUUID());
    await db()
      .update(orders)
      .set({ reservationExpiresAt: new Date(Date.now() - 60_000) })
      .where(eq(orders.id, order.orderId));
    return { f, order };
  }

  it('releases held stock and cancels the order', async () => {
    await configuredCheckout(async () => {
      const { f, order } = await expiredOrder();

      const summary = await expireUnpaidOrders();
      expect(summary.expired).toBe(1);
      expect(summary.releasedGroups).toBe(1);

      const inv = await readInventory(f.variantId, f.warehouseId);
      expect(inv.onHand).toBe(5);
      expect(inv.reserved).toBe(0);

      const [row] = await db().select().from(orders).where(eq(orders.id, order.orderId));
      expect(row.status).toBe('cancelled');
      expect(row.reservationExpiresAt).toBeNull();
    });
  });

  it('leaves an unexpired order alone', async () => {
    await configuredCheckout(async () => {
      const f = await createCheckoutFixture({ stock: 5, quantity: 1 });
      await checkout(f.userId, { addressId: f.addressId }, randomUUID());

      expect((await expireUnpaidOrders()).expired).toBe(0);
      expect((await readInventory(f.variantId, f.warehouseId)).reserved).toBe(1);
    });
  });

  it('never expires a paid order', async () => {
    await configuredCheckout(async () => {
      const { f, order } = await expiredOrder();
      const { confirmOrderPayment } = await import('@/modules/orders/order-service');
      await confirmOrderPayment(order.orderId);

      expect((await expireUnpaidOrders()).expired).toBe(0);

      const [row] = await db().select().from(orders).where(eq(orders.id, order.orderId));
      expect(row.status).toBe('confirmed');
      void f;
    });
  });

  it('releases exactly once when run repeatedly', async () => {
    await configuredCheckout(async () => {
      const { f } = await expiredOrder();

      await expireUnpaidOrders();
      const second = await expireUnpaidOrders();

      expect(second.expired).toBe(0);
      const balance = await readBalance(f.variantId, f.warehouseId);
      // Returned once, not twice: on-hand is the original 5, not 7.
      expect(balance!.onHand).toBe(5);
      expect(balance!.reserved).toBe(0);
    });
  });

  it('respects the batch limit', async () => {
    await configuredCheckout(async () => {
      for (let i = 0; i < 3; i++) await expiredOrder();

      const first = await expireUnpaidOrders(2);
      expect(first.expired).toBe(2);
      expect((await expireUnpaidOrders(2)).expired).toBe(1);
    });
  });

  it('runs through the real job queue', async () => {
    await configuredCheckout(async () => {
      await expiredOrder();

      const { enqueue } = await import('@/core/jobs/queue');
      const { runJobBatch } = await import('@/core/jobs/runner');
      const { JOB_TYPES } = await import('@/core/jobs/types');
      const { backgroundJobs } = await import('@/modules/platform/schema');

      await enqueue(JOB_TYPES.EXPIRE_UNPAID_ORDERS, { batchSize: 50 }, { uniqueKey: 'test:exp' });

      /*
       * Claiming uses FOR UPDATE SKIP LOCKED, so a single batch may
       * legitimately skip a row another connection still holds — that is the
       * property that makes concurrent workers safe. Asserting on one
       * batch counter is therefore flaky by construction; what matters is
       * that the job reaches a terminal success state, so drain until it does.
       */
      for (let attempt = 0; attempt < 5; attempt++) {
        await runJobBatch({ limit: 5 });
        const [row] = await db()
          .select()
          .from(backgroundJobs)
          .where(eq(backgroundJobs.type, JOB_TYPES.EXPIRE_UNPAID_ORDERS));
        if (row?.status === 'succeeded') break;
      }

      const [job] = await db()
        .select()
        .from(backgroundJobs)
        .where(eq(backgroundJobs.type, JOB_TYPES.EXPIRE_UNPAID_ORDERS));
      expect(job.status).toBe('succeeded');
      expect(JSON.parse(job.lastError ?? '{}').expired).toBe(1);
    });
  });
});
