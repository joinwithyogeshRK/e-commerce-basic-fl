import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { getDb } from '@/core/db/client';
import { minor } from '@/core/money';
import { users } from '@/modules/identity/schema';
import { orders, orderItems } from '@/modules/orders/schema';
import { auditLogs } from '@/modules/platform/schema';
import { inventory, inventoryReservations } from '@/modules/inventory/schema';
import { ROLES } from '@/core/security/rbac';
import { deleteUser, describeDeletion } from '@/modules/identity/user-admin';
import {
  createStockFixture,
  ensureRoles,
  resetDatabase,
  signedInAs,
  teardown,
} from '../helpers/db';

/**
 * Deleting an account, and everything that belongs to it.
 *
 * ── Why this is tested harder than it is used ──────────────────────────────
 * It is the only irreversible action in the admin. Everything else can be
 * undone from the same screen; this destroys orders — paid ones included —
 * and there is no export and no undo. A half-completed delete is worse than
 * none: `orders.user_id` is RESTRICT, so the statement order matters, and a
 * failure partway through a transaction that was not a transaction would
 * leave a customer with no account and their orders still standing.
 *
 * ── The quiet one ─────────────────────────────────────────────────────────
 * `inventory_reservations` carries `order_id` and `user_id` as plain uuid
 * columns with NO foreign key. Nothing in the database releases the stock a
 * deleted order was holding, so deleting the rows would subtract that stock
 * from what the shop can sell — permanently, with nothing left to explain
 * why. That is asserted here against real balances.
 */

const db = () => getDb();

beforeAll(ensureRoles);
beforeEach(resetDatabase);
afterAll(teardown);

let n = 0;
async function placeOrderFor(
  userId: string,
  opts: { paid?: boolean; total?: number; variantId?: string } = {}
) {
  n += 1;
  const total = minor(opts.total ?? 100_000);
  const [order] = await db()
    .insert(orders)
    .values({
      orderNumber: `AO-DEL-${String(n).padStart(4, '0')}`,
      userId,
      status: opts.paid ? 'confirmed' : 'pending',
      paymentStatus: opts.paid ? 'paid' : 'unpaid',
      currency: 'INR',
      subtotal: total,
      discountTotal: minor(0),
      shippingTotal: minor(0),
      taxTotal: minor(0),
      grandTotal: total,
      shippingAddress: { fullName: 'Doomed Customer' },
      placedAt: new Date(),
    })
    .returning();

  // `order_items.variant_id` is NOT NULL and RESTRICT — a real variant is
  // needed, and it is also what makes the delete order matter.
  const variantId = opts.variantId ?? (await createStockFixture(10)).variantId;
  await db().insert(orderItems).values({
    orderId: order.id,
    variantId,
    productTitle: 'A thing',
    sku: `SKU-DEL-${n}`,
    quantity: 1,
    unitPrice: total,
    lineSubtotal: total,
    lineDiscount: minor(0),
    lineTax: minor(0),
    lineTotal: total,
  });

  return order;
}

describe('describing what would be lost', () => {
  it('counts the orders and the money before anything is destroyed', async () => {
    const { userId } = await signedInAs(ROLES.CUSTOMER);
    await placeOrderFor(userId, { paid: true, total: 129_800 });
    await placeOrderFor(userId, { paid: true, total: 809_100 });
    await placeOrderFor(userId, { paid: false });

    const impact = await describeDeletion(userId);
    expect(impact.orders).toBe(3);
    expect(impact.paidOrders).toBe(2);
    expect(impact.paidTotals).toEqual([{ currency: 'INR', total: '9389.00' }]);
  });

  it('refuses to describe an account that does not exist', async () => {
    await expect(describeDeletion('00000000-0000-7000-8000-000000000000')).rejects.toThrow();
  });
});

describe('what it refuses to do', () => {
  it('will not let an administrator delete themselves', async () => {
    const { userId } = await signedInAs(ROLES.SUPER_ADMIN);
    await expect(deleteUser({ actorUserId: userId, userId })).rejects.toThrow(/your own account/i);
    expect(await db().select().from(users).where(eq(users.id, userId))).toHaveLength(1);
  });

  it('will not delete the last super admin', async () => {
    const admin = await signedInAs(ROLES.SUPER_ADMIN);
    const other = await signedInAs(ROLES.CUSTOMER);
    await expect(
      deleteUser({ actorUserId: other.userId, userId: admin.userId })
    ).rejects.toThrow(/only super admin/i);
  });

  it('deletes a super admin once another one exists', async () => {
    const first = await signedInAs(ROLES.SUPER_ADMIN);
    const second = await signedInAs(ROLES.SUPER_ADMIN);
    await expect(
      deleteUser({ actorUserId: first.userId, userId: second.userId })
    ).resolves.toBeTruthy();
  });
});

describe('deleting', () => {
  it('takes the account and every order with it', async () => {
    const actor = await signedInAs(ROLES.SUPER_ADMIN);
    const { userId } = await signedInAs(ROLES.CUSTOMER);
    await placeOrderFor(userId, { paid: true });
    await placeOrderFor(userId, { paid: false });

    await deleteUser({ actorUserId: actor.userId, userId });

    expect(await db().select().from(users).where(eq(users.id, userId))).toHaveLength(0);
    expect(await db().select().from(orders).where(eq(orders.userId, userId))).toHaveLength(0);
    // Line items are RESTRICT; a leftover row means the order delete only
    // appeared to work.
    const items = await db().select({ n: sql<number>`count(*)::int` }).from(orderItems);
    expect(items[0].n).toBe(0);
  });

  it('leaves other customers entirely alone', async () => {
    const actor = await signedInAs(ROLES.SUPER_ADMIN);
    const doomed = await signedInAs(ROLES.CUSTOMER);
    const keeper = await signedInAs(ROLES.CUSTOMER);
    await placeOrderFor(doomed.userId, { paid: true });
    const kept = await placeOrderFor(keeper.userId, { paid: true });

    await deleteUser({ actorUserId: actor.userId, userId: doomed.userId });

    expect(await db().select().from(users).where(eq(users.id, keeper.userId))).toHaveLength(1);
    const survivors = await db().select().from(orders).where(eq(orders.id, kept.id));
    expect(survivors).toHaveLength(1);
  });

  it('returns held stock to the pool instead of stranding it', async () => {
    const actor = await signedInAs(ROLES.SUPER_ADMIN);
    const { userId } = await signedInAs(ROLES.CUSTOMER);
    const fixture = await createStockFixture(40);

    const [before] = await db()
      .select({ reserved: inventory.reserved })
      .from(inventory)
      .where(eq(inventory.variantId, fixture.variantId));

    await db().insert(inventoryReservations).values({
      variantId: fixture.variantId,
      warehouseId: fixture.warehouseId,
      quantity: 5,
      status: 'held',
      reservationGroupId: '00000000-0000-7000-8000-00000000beef',
      userId,
      expiresAt: new Date(Date.now() + 3_600_000),
    });
    await db()
      .update(inventory)
      .set({ reserved: sql`${inventory.reserved} + 5` })
      .where(eq(inventory.variantId, fixture.variantId));

    await deleteUser({ actorUserId: actor.userId, userId });

    const [after] = await db()
      .select({ reserved: inventory.reserved })
      .from(inventory)
      .where(eq(inventory.variantId, fixture.variantId));

    // Back where it started — the five units are sellable again.
    expect(after.reserved).toBe(before.reserved);
    expect(
      await db()
        .select()
        .from(inventoryReservations)
        .where(eq(inventoryReservations.userId, userId))
    ).toHaveLength(0);
  });

  it('leaves a record of what it destroyed', async () => {
    const actor = await signedInAs(ROLES.SUPER_ADMIN);
    const { userId } = await signedInAs(ROLES.CUSTOMER);
    await placeOrderFor(userId, { paid: true, total: 500_000 });

    await deleteUser({ actorUserId: actor.userId, userId, reason: 'test cleanup' });

    const [entry] = await db()
      .select({ changes: auditLogs.changes })
      .from(auditLogs)
      .where(eq(auditLogs.action, 'user.deleted'));

    // The only surviving evidence those orders existed.
    const changes = entry.changes as { reason: string; destroyed: { orders: number; paidTotals: unknown[] } };
    expect(changes.reason).toBe('test cleanup');
    expect(changes.destroyed.orders).toBe(1);
    expect(changes.destroyed.paidTotals).toEqual([{ currency: 'INR', total: '5000.00' }]);
  });
});
