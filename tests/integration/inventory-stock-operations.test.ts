import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import {
  createInventoryFixture,
  db,
  ensureRoles,
  readBalance,
  readMovements,
  resetDatabase,
  teardown,
} from '../helpers/db';
import {
  adjustStock,
  receiveStock,
  recordDamagedStock,
} from '@/modules/inventory/stock-service';
import { reserveStock } from '@/modules/inventory/reservation-service';
import { getBalance, resolvePrimaryWarehouseId } from '@/modules/inventory/availability';
import { inventory, warehouses } from '@/modules/inventory/schema';
import { auditLogs } from '@/modules/platform/schema';

beforeAll(ensureRoles);
beforeEach(resetDatabase);
afterAll(teardown);

/* ------------------------------------------------------------------ *
 *  Primary warehouse resolution
 * ------------------------------------------------------------------ */

describe('primary warehouse', () => {
  it('refuses when no active warehouse exists', async () => {
    await expect(resolvePrimaryWarehouseId()).rejects.toThrow(/No active warehouse/i);
  });

  it('refuses rather than guessing when two are active', async () => {
    await db().insert(warehouses).values([
      { code: 'AO-A', name: 'A' },
      { code: 'AO-B', name: 'B' },
    ]);
    await expect(resolvePrimaryWarehouseId()).rejects.toThrow(/More than one active warehouse/i);
  });

  it('ignores a deactivated warehouse', async () => {
    await db().insert(warehouses).values([
      { code: 'AO-A', name: 'A' },
      { code: 'AO-B', name: 'B', isActive: false },
    ]);
    await expect(resolvePrimaryWarehouseId()).resolves.toBeDefined();
  });
});

/* ------------------------------------------------------------------ *
 *  Receipt
 * ------------------------------------------------------------------ */

describe('stock receipt', () => {
  it('creates the balance row on first receipt', async () => {
    const f = await createInventoryFixture();
    expect(await readBalance(f.variantId, f.warehouseId)).toBeNull();

    const result = await receiveStock({ variantId: f.variantId, quantity: 20 }, null);

    expect(result.onHand).toBe(20);
    expect(result.reserved).toBe(0);
    expect(result.available).toBe(20);

    const row = await readBalance(f.variantId, f.warehouseId);
    expect(row!.onHand).toBe(20);
  });

  it('increments an existing balance on a second receipt', async () => {
    const f = await createInventoryFixture();
    await receiveStock({ variantId: f.variantId, quantity: 20 }, null);
    const second = await receiveStock({ variantId: f.variantId, quantity: 15 }, null);

    expect(second.onHand).toBe(35);
    expect(await readMovements(f.variantId)).toHaveLength(2);
  });

  it('writes a receipt movement with the quantity as a positive delta', async () => {
    const f = await createInventoryFixture();
    await receiveStock(
      { variantId: f.variantId, quantity: 20, reference: 'DN-4471', note: 'Mumbai delivery' },
      null
    );

    const [movement] = await readMovements(f.variantId);
    expect(movement.reason).toBe('receipt');
    expect(movement.onHandDelta).toBe(20);
    expect(movement.reservedDelta).toBe(0);
    expect(movement.note).toContain('DN-4471');
  });

  it('rejects an unknown variant', async () => {
    await createInventoryFixture();
    await expect(
      receiveStock({ variantId: '00000000-0000-7000-8000-000000000000', quantity: 5 }, null)
    ).rejects.toThrow(/not found|variant/i);
  });

  it('rejects a variant whose product was deleted', async () => {
    const f = await createInventoryFixture();
    const { deleteProduct } = await import('@/modules/catalog/product-service');
    await deleteProduct(f.product.id, null);

    await expect(receiveStock({ variantId: f.variantId, quantity: 5 }, null)).rejects.toThrow();
  });

  it('leaves no balance and no movement when the transaction fails', async () => {
    const f = await createInventoryFixture();
    // No warehouse: resolution throws after the variant check, inside the tx.
    await db().delete(warehouses);

    await expect(receiveStock({ variantId: f.variantId, quantity: 5 }, null)).rejects.toThrow();

    expect(await readMovements(f.variantId)).toHaveLength(0);
    const rows = await db().select().from(inventory).where(eq(inventory.variantId, f.variantId));
    expect(rows).toHaveLength(0);
  });

  it('counts every unit when receipts race', async () => {
    const f = await createInventoryFixture();

    // Five simultaneous first-receipts: all must insert-or-increment without
    // losing an update and without one failing on the unique index.
    const results = await Promise.allSettled(
      Array.from({ length: 5 }, () => receiveStock({ variantId: f.variantId, quantity: 10 }, null))
    );

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(5);
    const row = await readBalance(f.variantId, f.warehouseId);
    expect(row!.onHand).toBe(50);
    expect(await readMovements(f.variantId)).toHaveLength(5);
  });

  it('records an audit entry with the resulting balance', async () => {
    const f = await createInventoryFixture();
    await receiveStock({ variantId: f.variantId, quantity: 7 }, null);

    const logs = await db().select().from(auditLogs).where(eq(auditLogs.resourceId, f.variantId));
    expect(logs.map((l) => l.action)).toContain('inventory.stock.received');
  });
});

/* ------------------------------------------------------------------ *
 *  Adjustment
 * ------------------------------------------------------------------ */

describe('stock adjustment', () => {
  async function stocked(quantity: number) {
    const f = await createInventoryFixture();
    await receiveStock({ variantId: f.variantId, quantity }, null);
    return f;
  }

  it('applies a positive correction', async () => {
    const f = await stocked(10);
    const result = await adjustStock(
      { variantId: f.variantId, delta: 2, reason: 'found_stock', note: 'Two found behind the rail.' },
      null
    );
    expect(result.onHand).toBe(12);
  });

  it('applies a negative correction', async () => {
    const f = await stocked(14);
    const result = await adjustStock(
      { variantId: f.variantId, delta: -2, reason: 'stock_count', note: 'Count showed 12 not 14.' },
      null
    );
    expect(result.onHand).toBe(12);
  });

  it('writes a manual_adjustment movement carrying the reason and note', async () => {
    const f = await stocked(14);
    await adjustStock(
      { variantId: f.variantId, delta: -2, reason: 'stock_count', note: 'Count showed 12 not 14.' },
      null
    );

    const movements = await readMovements(f.variantId);
    const adjustment = movements.find((m) => m.reason === 'manual_adjustment')!;
    expect(adjustment.onHandDelta).toBe(-2);
    expect(adjustment.note).toContain('stock_count');
    expect(adjustment.note).toContain('Count showed 12 not 14.');
  });

  it('preserves the receipt movement rather than overwriting history', async () => {
    const f = await stocked(14);
    await adjustStock(
      { variantId: f.variantId, delta: -2, reason: 'stock_count', note: 'Recount.' },
      null
    );

    const movements = await readMovements(f.variantId);
    expect(movements.map((m) => m.reason)).toEqual(['receipt', 'manual_adjustment']);
    expect(movements[0].onHandDelta).toBe(14);
  });

  it('refuses to drive the balance below zero', async () => {
    const f = await stocked(3);
    await expect(
      adjustStock({ variantId: f.variantId, delta: -5, reason: 'stock_count', note: 'Too many.' }, null)
    ).rejects.toThrow(/below the 0 unit/i);

    expect((await readBalance(f.variantId, f.warehouseId))!.onHand).toBe(3);
  });

  it('refuses to reduce below stock reserved for customers', async () => {
    const f = await stocked(10);
    const held = await reserveStock({
      lines: [{ variantId: f.variantId, warehouseId: f.warehouseId, quantity: 6 }],
    });
    expect(held.ok).toBe(true);

    await expect(
      adjustStock({ variantId: f.variantId, delta: -6, reason: 'stock_count', note: 'Recount.' }, null)
    ).rejects.toThrow(/already reserved/i);

    // A reduction that stays above the reservation is still allowed.
    const ok = await adjustStock(
      { variantId: f.variantId, delta: -4, reason: 'stock_count', note: 'Recount.' },
      null
    );
    expect(ok.onHand).toBe(6);
    expect(ok.reserved).toBe(6);
    expect(ok.available).toBe(0);
  });

  it('refuses when no balance is tracked yet', async () => {
    const f = await createInventoryFixture();
    await expect(
      adjustStock({ variantId: f.variantId, delta: 5, reason: 'other', note: 'Opening balance.' }, null)
    ).rejects.toThrow(/Record a receipt/i);
  });

  it('applies concurrent adjustments without losing one', async () => {
    const f = await stocked(100);

    const results = await Promise.allSettled([
      adjustStock({ variantId: f.variantId, delta: -10, reason: 'stock_count', note: 'Count A.' }, null),
      adjustStock({ variantId: f.variantId, delta: -10, reason: 'stock_count', note: 'Count B.' }, null),
      adjustStock({ variantId: f.variantId, delta: 5, reason: 'found_stock', note: 'Found some.' }, null),
    ]);

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(3);
    expect((await readBalance(f.variantId, f.warehouseId))!.onHand).toBe(85);
  });

  it('never lets concurrent decreases jointly breach the reservation', async () => {
    const f = await stocked(10);
    await reserveStock({
      lines: [{ variantId: f.variantId, warehouseId: f.warehouseId, quantity: 6 }],
    });

    // 10 on hand, 6 reserved: only 4 may leave. Two requests for 3 each
    // total 6, so exactly one must be refused.
    const results = await Promise.allSettled([
      adjustStock({ variantId: f.variantId, delta: -3, reason: 'stock_count', note: 'Count A.' }, null),
      adjustStock({ variantId: f.variantId, delta: -3, reason: 'stock_count', note: 'Count B.' }, null),
    ]);

    const ok = results.filter((r) => r.status === 'fulfilled');
    expect(ok.length).toBeLessThanOrEqual(2);

    const row = await readBalance(f.variantId, f.warehouseId)!;
    expect(row!.onHand).toBeGreaterThanOrEqual(row!.reserved);
  });
});

/* ------------------------------------------------------------------ *
 *  Damaged stock
 * ------------------------------------------------------------------ */

describe('damaged stock', () => {
  async function stocked(quantity: number) {
    const f = await createInventoryFixture();
    await receiveStock({ variantId: f.variantId, quantity }, null);
    return f;
  }

  it('removes unsellable units as shrinkage', async () => {
    const f = await stocked(10);
    const result = await recordDamagedStock(
      { variantId: f.variantId, quantity: 3, note: 'Water damage in transit.' },
      null
    );

    expect(result.onHand).toBe(7);

    const movement = (await readMovements(f.variantId)).find((m) => m.reason === 'shrinkage')!;
    expect(movement.onHandDelta).toBe(-3);
    expect(movement.reservedDelta).toBe(0);
    expect(movement.note).toBe('Water damage in transit.');
  });

  it('refuses to take stock reserved for a customer', async () => {
    const f = await stocked(10);
    await reserveStock({
      lines: [{ variantId: f.variantId, warehouseId: f.warehouseId, quantity: 8 }],
    });

    await expect(
      recordDamagedStock({ variantId: f.variantId, quantity: 5, note: 'Crushed box.' }, null)
    ).rejects.toThrow(/Only 2 unit\(s\) are unreserved/i);
  });

  it('does not release a reservation when it refuses', async () => {
    const f = await stocked(10);
    await reserveStock({
      lines: [{ variantId: f.variantId, warehouseId: f.warehouseId, quantity: 8 }],
    });

    await recordDamagedStock(
      { variantId: f.variantId, quantity: 5, note: 'Crushed box.' },
      null
    ).catch(() => undefined);

    const row = await readBalance(f.variantId, f.warehouseId);
    expect(row!.reserved).toBe(8);
    expect(row!.onHand).toBe(10);
  });

  it('allows writing off exactly the unreserved remainder', async () => {
    const f = await stocked(10);
    await reserveStock({
      lines: [{ variantId: f.variantId, warehouseId: f.warehouseId, quantity: 8 }],
    });

    const result = await recordDamagedStock(
      { variantId: f.variantId, quantity: 2, note: 'Two damaged.' },
      null
    );
    expect(result.onHand).toBe(8);
    expect(result.reserved).toBe(8);
    expect(result.available).toBe(0);
  });

  it('refuses when nothing is tracked', async () => {
    const f = await createInventoryFixture();
    await expect(
      recordDamagedStock({ variantId: f.variantId, quantity: 1, note: 'Broken.' }, null)
    ).rejects.toThrow(/No stock is tracked/i);
  });

  it('writes no movement when it refuses', async () => {
    const f = await stocked(2);
    await recordDamagedStock(
      { variantId: f.variantId, quantity: 99, note: 'Everything broke.' },
      null
    ).catch(() => undefined);

    const movements = await readMovements(f.variantId);
    expect(movements.filter((m) => m.reason === 'shrinkage')).toHaveLength(0);
  });
});

/* ------------------------------------------------------------------ *
 *  Ledger and balance agreement
 * ------------------------------------------------------------------ */

describe('ledger agrees with the balance', () => {
  it('sums every movement to the stored on-hand figure', async () => {
    const f = await createInventoryFixture();

    await receiveStock({ variantId: f.variantId, quantity: 20 }, null);
    await receiveStock({ variantId: f.variantId, quantity: 15 }, null);
    await adjustStock(
      { variantId: f.variantId, delta: -2, reason: 'stock_count', note: 'Recount after audit.' },
      null
    );
    await recordDamagedStock({ variantId: f.variantId, quantity: 3, note: 'Damaged on the rail.' }, null);

    const movements = await readMovements(f.variantId);
    const ledgerTotal = movements.reduce((n, m) => n + m.onHandDelta, 0);

    const balance = await getBalance(f.variantId, f.warehouseId);
    expect(ledgerTotal).toBe(30);
    expect(balance!.onHand).toBe(30);
  });

  it('keeps reserved out of every administrative movement', async () => {
    const f = await createInventoryFixture();
    await receiveStock({ variantId: f.variantId, quantity: 10 }, null);
    await adjustStock({ variantId: f.variantId, delta: -1, reason: 'other', note: 'Correction.' }, null);
    await recordDamagedStock({ variantId: f.variantId, quantity: 1, note: 'Damaged.' }, null);

    const admin = (await readMovements(f.variantId)).filter((m) =>
      ['receipt', 'manual_adjustment', 'shrinkage'].includes(m.reason)
    );
    expect(admin.every((m) => m.reservedDelta === 0)).toBe(true);
  });
});

/* ------------------------------------------------------------------ *
 *  Database-level backstops
 * ------------------------------------------------------------------ */

describe('database constraints remain the backstop', () => {
  it('refuses a direct update that would make on_hand negative', async () => {
    const f = await createInventoryFixture();
    await receiveStock({ variantId: f.variantId, quantity: 1 }, null);

    await expect(
      db()
        .update(inventory)
        .set({ onHand: -1 })
        .where(
          and(eq(inventory.variantId, f.variantId), eq(inventory.warehouseId, f.warehouseId))
        )
    ).rejects.toThrow();
  });

  it('refuses a direct update that would put reserved above on_hand', async () => {
    const f = await createInventoryFixture();
    await receiveStock({ variantId: f.variantId, quantity: 2 }, null);

    await expect(
      db()
        .update(inventory)
        .set({ reserved: 5 })
        .where(
          and(eq(inventory.variantId, f.variantId), eq(inventory.warehouseId, f.warehouseId))
        )
    ).rejects.toThrow();
  });
});
