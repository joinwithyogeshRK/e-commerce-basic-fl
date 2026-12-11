import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createStockFixture,
  readInventory,
  resetDatabase,
  teardown,
} from '../helpers/db';
import {
  commitReservations,
  expireStaleReservations,
  getAvailability,
  releaseReservations,
  reserveStock,
} from '@/modules/inventory/reservation-service';
import { db } from '../helpers/db';
import { inventoryReservations } from '@/core/db/schema';
import { eq, sql } from 'drizzle-orm';

/**
 * The oversell tests.
 *
 * Each of these runs real concurrent transactions against real Postgres. A
 * mocked database cannot fail these tests, which is the whole point.
 */

describe('inventory reservation under concurrency', () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  afterAll(async () => {
    await teardown();
  });

  it('allows exactly one of two simultaneous buyers to take the last unit', async () => {
    const f = await createStockFixture(1);

    const line = { variantId: f.variantId, warehouseId: f.warehouseId, quantity: 1 };
    const [a, b] = await Promise.all([
      reserveStock({ lines: [line] }),
      reserveStock({ lines: [line] }),
    ]);

    const winners = [a, b].filter((r) => r.ok);
    const losers = [a, b].filter((r) => !r.ok);

    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);
    expect(losers[0].ok).toBe(false);
    if (!losers[0].ok) expect(losers[0].error.code).toBe('INSUFFICIENT_STOCK');

    const inv = await readInventory(f.variantId, f.warehouseId);
    expect(inv.reserved).toBe(1);
    expect(inv.onHand).toBe(1);
  });

  it('never oversells when 20 buyers race for 5 units', async () => {
    const f = await createStockFixture(5);
    const line = { variantId: f.variantId, warehouseId: f.warehouseId, quantity: 1 };

    const results = await Promise.all(
      Array.from({ length: 20 }, () => reserveStock({ lines: [line] }))
    );

    const succeeded = results.filter((r) => r.ok).length;
    expect(succeeded).toBe(5);

    const inv = await readInventory(f.variantId, f.warehouseId);
    expect(inv.reserved).toBe(5);
    expect(inv.reserved).toBeLessThanOrEqual(inv.onHand);
  });

  it('respects safety stock when computing availability', async () => {
    const f = await createStockFixture(10, { safetyStock: 8 });

    const ok = await reserveStock({
      lines: [{ variantId: f.variantId, warehouseId: f.warehouseId, quantity: 2 }],
    });
    expect(ok.ok).toBe(true);

    const tooMany = await reserveStock({
      lines: [{ variantId: f.variantId, warehouseId: f.warehouseId, quantity: 1 }],
    });
    expect(tooMany.ok).toBe(false);

    const available = await getAvailability([f.variantId]);
    expect(available.get(f.variantId)).toBe(0);
  });

  it('rolls back every line when a later line is short (all-or-nothing)', async () => {
    const plenty = await createStockFixture(50);
    const scarce = await createStockFixture(1);

    const result = await reserveStock({
      lines: [
        { variantId: plenty.variantId, warehouseId: plenty.warehouseId, quantity: 5 },
        { variantId: scarce.variantId, warehouseId: scarce.warehouseId, quantity: 99 },
      ],
    });

    expect(result.ok).toBe(false);

    // The successful first line must have been rolled back with the transaction.
    const a = await readInventory(plenty.variantId, plenty.warehouseId);
    const b = await readInventory(scarce.variantId, scarce.warehouseId);
    expect(a.reserved).toBe(0);
    expect(b.reserved).toBe(0);

    const held = await db()
      .select()
      .from(inventoryReservations)
      .where(eq(inventoryReservations.variantId, plenty.variantId));
    expect(held).toHaveLength(0);
  });

  it('does not deadlock when two multi-line checkouts take the same variants in opposite order', async () => {
    // Stock must exceed demand, otherwise a legitimate INSUFFICIENT_STOCK
    // would be indistinguishable from a deadlock abort.
    const x = await createStockFixture(20);
    const y = await createStockFixture(20);

    const forward = [
      { variantId: x.variantId, warehouseId: x.warehouseId, quantity: 1 },
      { variantId: y.variantId, warehouseId: y.warehouseId, quantity: 1 },
    ];
    const reverse = [...forward].reverse();

    const results = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        reserveStock({ lines: i % 2 === 0 ? forward : reverse })
      )
    );

    // Canonical lock ordering makes a lock cycle impossible, so none of these
    // may fail — and specifically none may fail with the CONFLICT code that a
    // deadlock abort (SQLSTATE 40P01) would surface as.
    const deadlocked = results.filter((r) => !r.ok && r.error.code === 'CONFLICT');
    expect(deadlocked).toHaveLength(0);
    expect(results.every((r) => r.ok)).toBe(true);

    const invX = await readInventory(x.variantId, x.warehouseId);
    expect(invX.reserved).toBe(12);
  });

  it('commits a reservation into a permanent stock decrement', async () => {
    const f = await createStockFixture(3);
    const r = await reserveStock({
      lines: [{ variantId: f.variantId, warehouseId: f.warehouseId, quantity: 2 }],
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;

    const orderId = (await import('@/core/ids')).uuidv7();
    await commitReservations(r.value.reservationGroupId, orderId);

    const inv = await readInventory(f.variantId, f.warehouseId);
    expect(inv.onHand).toBe(1);
    expect(inv.reserved).toBe(0);
  });

  it('returns stock to the pool when a reservation is released', async () => {
    const f = await createStockFixture(4);
    const r = await reserveStock({
      lines: [{ variantId: f.variantId, warehouseId: f.warehouseId, quantity: 3 }],
    });
    if (!r.ok) throw new Error('setup failed');

    await releaseReservations(r.value.reservationGroupId);

    const inv = await readInventory(f.variantId, f.warehouseId);
    expect(inv.reserved).toBe(0);
    expect(inv.onHand).toBe(4);
  });

  it('is safe to release the same group twice', async () => {
    const f = await createStockFixture(4);
    const r = await reserveStock({
      lines: [{ variantId: f.variantId, warehouseId: f.warehouseId, quantity: 3 }],
    });
    if (!r.ok) throw new Error('setup failed');

    await releaseReservations(r.value.reservationGroupId);
    await releaseReservations(r.value.reservationGroupId);

    const inv = await readInventory(f.variantId, f.warehouseId);
    expect(inv.reserved).toBe(0);
  });

  it('expires abandoned holds and frees the stock', async () => {
    const f = await createStockFixture(2);
    const r = await reserveStock(
      { lines: [{ variantId: f.variantId, warehouseId: f.warehouseId, quantity: 2 }], ttlMs: -1000 },
    );
    if (!r.ok) throw new Error('setup failed');

    expect((await readInventory(f.variantId, f.warehouseId)).reserved).toBe(2);

    const released = await expireStaleReservations();
    expect(released).toBeGreaterThanOrEqual(1);

    const inv = await readInventory(f.variantId, f.warehouseId);
    expect(inv.reserved).toBe(0);

    const [res] = await db()
      .select()
      .from(inventoryReservations)
      .where(eq(inventoryReservations.reservationGroupId, r.value.reservationGroupId));
    expect(res.status).toBe('expired');
  });

  it('refuses to let the database go negative even if asked directly', async () => {
    const f = await createStockFixture(1);
    // Bypass the service entirely: the CHECK constraint is the last line of defence.
    await expect(
      db().execute(
        sql`UPDATE inventory SET reserved = 5 WHERE variant_id = ${f.variantId}`
      )
    ).rejects.toThrow();
  });
});
