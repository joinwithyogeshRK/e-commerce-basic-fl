import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { createStockFixture, db, readInventory, resetDatabase, teardown } from '../helpers/db';
import { carts, cartItems, orders, orderItems } from '@/core/db/schema';
import { placeOrder, cancelOrder, confirmOrderPayment } from '@/modules/orders/order-service';
import { withIdempotency } from '@/core/http/idempotency';
import { minor } from '@/core/money';

async function seedCart(f: Awaited<ReturnType<typeof createStockFixture>>, quantity = 1) {
  const [cart] = await db()
    .insert(carts)
    .values({ userId: f.userId, status: 'active', currency: 'INR' })
    .returning({ id: carts.id });

  await db().insert(cartItems).values({
    cartId: cart.id,
    variantId: f.variantId,
    quantity,
    unitPriceSnapshot: minor(199900),
  });

  return cart.id;
}

describe('order placement', () => {
  beforeEach(async () => {
    await resetDatabase();
  });
  afterAll(async () => {
    await teardown();
  });

  it('creates an order, reserves stock and converts the cart in one transaction', async () => {
    const f = await createStockFixture(5);
    const cartId = await seedCart(f, 2);

    const order = await placeOrder({
      cartId,
      userId: f.userId,
      email: 'buyer@test.local',
      shippingAddress: { city: 'Mumbai' },
      warehouseId: f.warehouseId,
    });

    expect(order.orderNumber).toMatch(/^AO-\d{8}-[0-9A-F]{6}$/);

    // 2 x 199900 = 399800 subtotal, + 8% tax = 31984 -> 431784
    expect(order.grandTotal).toBe(431784);

    const inv = await readInventory(f.variantId, f.warehouseId);
    expect(inv.reserved).toBe(2);
    expect(inv.onHand).toBe(5);

    const [cart] = await db().select().from(carts).where(eq(carts.id, cartId));
    expect(cart.status).toBe('converted');

    const items = await db().select().from(orderItems).where(eq(orderItems.orderId, order.orderId));
    expect(items).toHaveLength(1);
    expect(items[0].sellerId).toBe(f.sellerId);
  });

  it('leaves no order and no reservation when stock is insufficient', async () => {
    const f = await createStockFixture(1);
    const cartId = await seedCart(f, 5);

    await expect(
      placeOrder({
        cartId,
        userId: f.userId,
        email: 'buyer@test.local',
        shippingAddress: {},
        warehouseId: f.warehouseId,
      })
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_STOCK' });

    expect(await db().select().from(orders)).toHaveLength(0);
    const inv = await readInventory(f.variantId, f.warehouseId);
    expect(inv.reserved).toBe(0);

    // The cart must survive a failed checkout so the customer can adjust it.
    const [cart] = await db().select().from(carts).where(eq(carts.id, cartId));
    expect(cart.status).toBe('active');
  });

  it('refuses to check out a cart belonging to another customer', async () => {
    const f = await createStockFixture(5);
    const cartId = await seedCart(f, 1);

    await expect(
      placeOrder({
        cartId,
        userId: randomUUID(),
        email: 'attacker@test.local',
        shippingAddress: {},
        warehouseId: f.warehouseId,
      })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('rejects checkout when the catalog price moved since the cart was viewed', async () => {
    const f = await createStockFixture(5);
    const cartId = await seedCart(f, 1);

    await expect(
      placeOrder({
        cartId,
        userId: f.userId,
        email: 'buyer@test.local',
        shippingAddress: {},
        warehouseId: f.warehouseId,
        expectedUnitPrices: { [f.variantId]: 100000 },
      })
    ).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });

    expect(await db().select().from(orders)).toHaveLength(0);
  });

  it('creates exactly one order when the same checkout is submitted twice', async () => {
    const f = await createStockFixture(10);
    const cartId = await seedCart(f, 1);
    const key = randomUUID();

    const submit = () =>
      withIdempotency({ scope: 'orders.create', key, payload: { cartId } }, async () => ({
        value: await placeOrder({
          cartId,
          userId: f.userId,
          email: 'buyer@test.local',
          shippingAddress: {},
          warehouseId: f.warehouseId,
        }),
      }));

    const first = await submit();
    const second = await submit();

    expect(first.status).toBe('executed');
    expect(second.status).toBe('replayed');
    expect(second.value.orderId).toBe(first.value.orderId);

    expect(await db().select().from(orders)).toHaveLength(1);
    const inv = await readInventory(f.variantId, f.warehouseId);
    expect(inv.reserved).toBe(1);
  });

  it('commits stock on payment confirmation and is safe to confirm twice', async () => {
    const f = await createStockFixture(4);
    const cartId = await seedCart(f, 2);
    const order = await placeOrder({
      cartId,
      userId: f.userId,
      email: 'buyer@test.local',
      shippingAddress: {},
      warehouseId: f.warehouseId,
    });

    await confirmOrderPayment(order.orderId);
    await confirmOrderPayment(order.orderId); // must be a no-op

    const inv = await readInventory(f.variantId, f.warehouseId);
    expect(inv.onHand).toBe(2);
    expect(inv.reserved).toBe(0);

    const [row] = await db().select().from(orders).where(eq(orders.id, order.orderId));
    expect(row.status).toBe('confirmed');
    expect(row.paymentStatus).toBe('paid');
  });

  it('returns held stock when an unpaid order is cancelled', async () => {
    const f = await createStockFixture(4);
    const cartId = await seedCart(f, 3);
    const order = await placeOrder({
      cartId,
      userId: f.userId,
      email: 'buyer@test.local',
      shippingAddress: {},
      warehouseId: f.warehouseId,
    });

    await cancelOrder(order.orderId, 'customer changed their mind');

    const inv = await readInventory(f.variantId, f.warehouseId);
    expect(inv.reserved).toBe(0);
    expect(inv.onHand).toBe(4);
  });
});
