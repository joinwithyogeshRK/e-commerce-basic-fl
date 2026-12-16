import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import {
  createInventoryFixture,
  db,
  ensureRoles,
  readBalance,
  resetDatabase,
  teardown,
} from '../helpers/db';
import { adjustStock, receiveStock, recordDamagedStock } from '@/modules/inventory/stock-service';
import { reserveStock } from '@/modules/inventory/reservation-service';
import {
  getInventorySummary,
  listInventory,
  listMovements,
  listUntrackedVariants,
  searchVariants,
} from '@/modules/inventory/repository';
import { reconcileInventoryBalances } from '@/modules/inventory/reconciliation';
import { inventory, inventoryMovements } from '@/modules/inventory/schema';
import { inventoryListQuerySchema, movementListQuerySchema } from '@/modules/inventory/validation';

beforeAll(ensureRoles);
beforeEach(resetDatabase);
afterAll(teardown);

const listQuery = (over: Record<string, unknown> = {}) => ({
  ...inventoryListQuerySchema.parse({}),
  ...over,
});
const moveQuery = (over: Record<string, unknown> = {}) => ({
  ...movementListQuerySchema.parse({}),
  ...over,
});

/* ------------------------------------------------------------------ *
 *  Movement history
 * ------------------------------------------------------------------ */

describe('movement history', () => {
  it('records each operation with its reason and signed delta', async () => {
    const f = await createInventoryFixture();
    await receiveStock({ variantId: f.variantId, quantity: 20 }, null);
    await adjustStock({ variantId: f.variantId, delta: -2, reason: 'stock_count', note: 'Recount.' }, null);
    await recordDamagedStock({ variantId: f.variantId, quantity: 3, note: 'Damaged.' }, null);

    const page = await listMovements(moveQuery({ variantId: f.variantId }));

    // Newest first.
    expect(page.items.map((m) => m.reason)).toEqual([
      'shrinkage',
      'manual_adjustment',
      'receipt',
    ]);
    expect(page.items.map((m) => m.onHandDelta)).toEqual([-3, -2, 20]);
  });

  it('shows the running balance after each movement', async () => {
    const f = await createInventoryFixture();
    await receiveStock({ variantId: f.variantId, quantity: 20 }, null);
    await adjustStock({ variantId: f.variantId, delta: -2, reason: 'stock_count', note: 'Recount.' }, null);
    await recordDamagedStock({ variantId: f.variantId, quantity: 3, note: 'Damaged.' }, null);

    const page = await listMovements(moveQuery({ variantId: f.variantId }));
    // Oldest to newest: 20, 18, 15 — the last equals the stored balance.
    expect(page.items.map((m) => m.balanceAfter).reverse()).toEqual([20, 18, 15]);

    const balance = await readBalance(f.variantId, f.warehouseId);
    expect(page.items[0].balanceAfter).toBe(balance!.onHand);
  });

  it('carries product, SKU and variant options for display', async () => {
    const f = await createInventoryFixture();
    await receiveStock({ variantId: f.variantId, quantity: 5 }, null);

    const [row] = (await listMovements(moveQuery({ variantId: f.variantId }))).items;
    expect(row.sku).toBe(f.sku);
    expect(row.productTitle).toBe(f.product.title);
    expect(row.options).toHaveProperty('size');
  });

  it('filters by reason', async () => {
    const f = await createInventoryFixture();
    await receiveStock({ variantId: f.variantId, quantity: 20 }, null);
    await recordDamagedStock({ variantId: f.variantId, quantity: 3, note: 'Damaged.' }, null);

    const page = await listMovements(moveQuery({ reason: 'shrinkage' }));
    expect(page.items).toHaveLength(1);
    expect(page.items[0].reason).toBe('shrinkage');
  });

  it('filters by SKU', async () => {
    const f = await createInventoryFixture();
    await receiveStock({ variantId: f.variantId, quantity: 20 }, null);

    expect((await listMovements(moveQuery({ sku: f.sku }))).items).toHaveLength(1);
    expect((await listMovements(moveQuery({ sku: 'NOT-A-SKU' }))).items).toHaveLength(0);
  });

  it('filters by date range', async () => {
    const f = await createInventoryFixture();
    await receiveStock({ variantId: f.variantId, quantity: 20 }, null);

    const future = new Date(Date.now() + 86_400_000).toISOString();
    const past = new Date(Date.now() - 86_400_000).toISOString();

    expect((await listMovements(moveQuery({ from: past, to: future }))).items).toHaveLength(1);
    expect((await listMovements(moveQuery({ from: future }))).items).toHaveLength(0);
  });

  it('paginates server-side and reports a total', async () => {
    const f = await createInventoryFixture();
    for (let i = 0; i < 5; i++) {
      await receiveStock({ variantId: f.variantId, quantity: 1 }, null);
    }

    const first = await listMovements(moveQuery({ limit: 2, page: 1 }));
    const second = await listMovements(moveQuery({ limit: 2, page: 2 }));
    const third = await listMovements(moveQuery({ limit: 2, page: 3 }));

    expect(first.total).toBe(5);
    expect(first.pages).toBe(3);
    expect(first.items).toHaveLength(2);
    expect(third.items).toHaveLength(1);

    const ids = [...first.items, ...second.items, ...third.items].map((m) => m.id);
    expect(new Set(ids).size).toBe(5);
  });

  it('is append-only: the ledger exposes no update or delete path', async () => {
    const repository = await import('@/modules/inventory/repository');
    const exported = Object.keys(repository);

    expect(exported.some((name) => /update|delete|remove|edit/i.test(name))).toBe(false);

    // The service layer writes movements but never rewrites them.
    const service = await import('@/modules/inventory/stock-service');
    expect(Object.keys(service).sort()).toEqual([
      'adjustStock',
      'receiveStock',
      'recordDamagedStock',
    ]);
  });

  it('keeps a corrected mistake visible as two movements, not one', async () => {
    const f = await createInventoryFixture();
    await receiveStock({ variantId: f.variantId, quantity: 100 }, null);
    // The receipt was wrong; the correction is a new row, not an edit.
    await adjustStock(
      { variantId: f.variantId, delta: -90, reason: 'data_entry_error', note: 'Received 10, not 100.' },
      null
    );

    const page = await listMovements(moveQuery({ variantId: f.variantId }));
    expect(page.total).toBe(2);
    expect(page.items.map((m) => m.onHandDelta).sort((a, b) => a - b)).toEqual([-90, 100]);
  });
});

/* ------------------------------------------------------------------ *
 *  Inventory list, summary and low stock
 * ------------------------------------------------------------------ */

describe('inventory list', () => {
  it('reports on-hand, reserved, safety stock and available together', async () => {
    const f = await createInventoryFixture();
    await receiveStock({ variantId: f.variantId, quantity: 10 }, null);
    await db()
      .update(inventory)
      .set({ safetyStock: 2 })
      .where(eq(inventory.variantId, f.variantId));
    await reserveStock({
      lines: [{ variantId: f.variantId, warehouseId: f.warehouseId, quantity: 3 }],
    });

    const [row] = (await listInventory(listQuery())).items;
    expect(row.onHand).toBe(10);
    expect(row.reserved).toBe(3);
    expect(row.safetyStock).toBe(2);
    // The one definition: 10 - 3 - 2.
    expect(row.available).toBe(5);
  });

  it('never reports negative availability', async () => {
    const f = await createInventoryFixture();
    await receiveStock({ variantId: f.variantId, quantity: 2 }, null);
    await db()
      .update(inventory)
      .set({ safetyStock: 10 })
      .where(eq(inventory.variantId, f.variantId));

    const [row] = (await listInventory(listQuery())).items;
    expect(row.available).toBe(0);
  });

  it('filters by SKU or product title', async () => {
    const f = await createInventoryFixture();
    await receiveStock({ variantId: f.variantId, quantity: 5 }, null);

    expect((await listInventory(listQuery({ q: f.sku }))).items).toHaveLength(1);
    expect((await listInventory(listQuery({ q: 'zzz-no-match' }))).items).toHaveLength(0);
  });

  it('paginates', async () => {
    const f = await createInventoryFixture({ variants: 3 });
    for (const v of f.variants) await receiveStock({ variantId: v.id, quantity: 5 }, null);

    const page = await listInventory(listQuery({ limit: 2, page: 1 }));
    expect(page.total).toBe(3);
    expect(page.pages).toBe(2);
    expect(page.items).toHaveLength(2);
  });

  it('sorts by lowest availability first', async () => {
    const f = await createInventoryFixture({ variants: 3 });
    await receiveStock({ variantId: f.variants[0].id, quantity: 50 }, null);
    await receiveStock({ variantId: f.variants[1].id, quantity: 1 }, null);
    await receiveStock({ variantId: f.variants[2].id, quantity: 20 }, null);

    const page = await listInventory(listQuery({ sort: 'available_asc' }));
    expect(page.items.map((r) => r.available)).toEqual([1, 20, 50]);
  });
});

describe('low stock', () => {
  it('flags a variant at or below its reorder point', async () => {
    const f = await createInventoryFixture();
    await receiveStock({ variantId: f.variantId, quantity: 4 }, null);
    await db()
      .update(inventory)
      .set({ reorderPoint: 5 })
      .where(eq(inventory.variantId, f.variantId));

    const page = await listInventory(listQuery({ lowStock: true }));
    expect(page.items).toHaveLength(1);
    expect(page.items[0].isLowStock).toBe(true);
  });

  it('does not flag a variant with no configured threshold', async () => {
    const f = await createInventoryFixture();
    await receiveStock({ variantId: f.variantId, quantity: 0 + 1 }, null);
    // reorderPoint stays at its default of 0.
    expect((await listInventory(listQuery({ lowStock: true }))).items).toHaveLength(0);
  });

  it('counts reserved stock against availability when deciding', async () => {
    const f = await createInventoryFixture();
    await receiveStock({ variantId: f.variantId, quantity: 10 }, null);
    await db()
      .update(inventory)
      .set({ reorderPoint: 5 })
      .where(eq(inventory.variantId, f.variantId));

    expect((await listInventory(listQuery({ lowStock: true }))).items).toHaveLength(0);

    // 8 reserved leaves 2 sellable, which is at or below the threshold of 5.
    await reserveStock({
      lines: [{ variantId: f.variantId, warehouseId: f.warehouseId, quantity: 8 }],
    });
    expect((await listInventory(listQuery({ lowStock: true }))).items).toHaveLength(1);
  });
});

describe('summary', () => {
  it('totals tracked stock and counts low-stock variants', async () => {
    const f = await createInventoryFixture({ variants: 2 });
    await receiveStock({ variantId: f.variants[0].id, quantity: 10 }, null);
    await receiveStock({ variantId: f.variants[1].id, quantity: 4 }, null);
    await db()
      .update(inventory)
      .set({ reorderPoint: 5 })
      .where(eq(inventory.variantId, f.variants[1].id));

    const summary = await getInventorySummary();
    expect(summary.trackedVariants).toBe(2);
    expect(summary.onHand).toBe(14);
    expect(summary.available).toBe(14);
    expect(summary.lowStock).toBe(1);
  });

  it('reports untracked variants rather than calling them zero', async () => {
    const f = await createInventoryFixture({ variants: 2 });
    await receiveStock({ variantId: f.variants[0].id, quantity: 10 }, null);

    const summary = await getInventorySummary();
    expect(summary.trackedVariants).toBe(1);
    expect(summary.untrackedVariants).toBe(1);

    const untracked = await listUntrackedVariants();
    expect(untracked.map((u) => u.variantId)).toEqual([f.variants[1].id]);
  });
});

describe('variant search', () => {
  it('finds a variant by SKU and reports whether it is tracked', async () => {
    const f = await createInventoryFixture();
    const before = await searchVariants(f.sku);
    expect(before[0].tracked).toBe(false);

    await receiveStock({ variantId: f.variantId, quantity: 5 }, null);
    const after = await searchVariants(f.sku);
    expect(after[0].tracked).toBe(true);
    expect(after[0].onHand).toBe(5);
  });
});

/* ------------------------------------------------------------------ *
 *  Reconciliation
 * ------------------------------------------------------------------ */

describe('reconciliation', () => {
  it('reports nothing when balances match the ledger', async () => {
    const f = await createInventoryFixture();
    await receiveStock({ variantId: f.variantId, quantity: 20 }, null);
    await adjustStock({ variantId: f.variantId, delta: -2, reason: 'stock_count', note: 'Recount.' }, null);

    expect(await reconcileInventoryBalances()).toEqual([]);
  });

  it('detects on-hand drift', async () => {
    const f = await createInventoryFixture();
    await receiveStock({ variantId: f.variantId, quantity: 20 }, null);

    // Simulate the bug class this job exists to catch: a balance moved
    // without a matching ledger row.
    await db()
      .update(inventory)
      .set({ onHand: 25 })
      .where(eq(inventory.variantId, f.variantId));

    const drift = await reconcileInventoryBalances();
    expect(drift).toHaveLength(1);
    expect(drift[0].balanceOnHand).toBe(25);
    expect(drift[0].ledgerOnHand).toBe(20);
    expect(drift[0].onHandDrift).toBe(5);
  });

  it('detects reserved drift', async () => {
    const f = await createInventoryFixture();
    await receiveStock({ variantId: f.variantId, quantity: 20 }, null);
    await db()
      .update(inventory)
      .set({ reserved: 4 })
      .where(eq(inventory.variantId, f.variantId));

    const drift = await reconcileInventoryBalances();
    expect(drift[0].reservedDrift).toBe(4);
  });

  it('does not attribute one variant movements to another', async () => {
    // The defect fixed in Phase 4: an uncorrelated subquery summed the whole
    // movements table for every row, so two healthy variants looked drifted.
    const f = await createInventoryFixture({ variants: 2 });
    await receiveStock({ variantId: f.variants[0].id, quantity: 20 }, null);
    await receiveStock({ variantId: f.variants[1].id, quantity: 7 }, null);

    expect(await reconcileInventoryBalances()).toEqual([]);
  });

  it('can be scoped to one variant', async () => {
    const f = await createInventoryFixture({ variants: 2 });
    await receiveStock({ variantId: f.variants[0].id, quantity: 20 }, null);
    await receiveStock({ variantId: f.variants[1].id, quantity: 7 }, null);
    await db()
      .update(inventory)
      .set({ onHand: 99 })
      .where(eq(inventory.variantId, f.variants[1].id));

    expect(await reconcileInventoryBalances(f.variants[0].id)).toEqual([]);
    expect(await reconcileInventoryBalances(f.variants[1].id)).toHaveLength(1);
  });

  it('never repairs the balance it reports', async () => {
    const f = await createInventoryFixture();
    await receiveStock({ variantId: f.variantId, quantity: 20 }, null);
    await db()
      .update(inventory)
      .set({ onHand: 25 })
      .where(eq(inventory.variantId, f.variantId));

    await reconcileInventoryBalances();
    await reconcileInventoryBalances();

    // Still 25, and no compensating movement invented.
    expect((await readBalance(f.variantId, f.warehouseId))!.onHand).toBe(25);
    const [{ count }] = await db()
      .select({ count: sql<number>`count(*)::int` })
      .from(inventoryMovements)
      .where(eq(inventoryMovements.variantId, f.variantId));
    expect(Number(count)).toBe(1);
  });

  it('is safe to run repeatedly and returns the same answer', async () => {
    const f = await createInventoryFixture();
    await receiveStock({ variantId: f.variantId, quantity: 20 }, null);

    const a = await reconcileInventoryBalances();
    const b = await reconcileInventoryBalances();
    expect(a).toEqual(b);
  });

  it('returns an empty report when there is no inventory at all', async () => {
    await expect(reconcileInventoryBalances()).resolves.toEqual([]);
  });
});

/* ------------------------------------------------------------------ *
 *  Scheduled execution
 * ------------------------------------------------------------------ */

describe('reconciliation as a scheduled job', () => {
  it('runs through the real queue and reports drift in its summary', async () => {
    const { enqueue } = await import('@/core/jobs/queue');
    const { runJobBatch } = await import('@/core/jobs/runner');
    const { JOB_TYPES } = await import('@/core/jobs/types');
    const { backgroundJobs } = await import('@/modules/platform/schema');

    const f = await createInventoryFixture();
    await receiveStock({ variantId: f.variantId, quantity: 20 }, null);
    await db().update(inventory).set({ onHand: 25 }).where(eq(inventory.variantId, f.variantId));

    // A fresh unique key each run. `enqueue` is ON CONFLICT DO NOTHING, so a
    // fixed key silently returns null if a row with it survives anywhere —
    // and the test would then be asserting about somebody else's job.
    const jobId = await enqueue(
      JOB_TYPES.RECONCILE_INVENTORY,
      {},
      { uniqueKey: `test:reconcile:${randomUUID()}` }
    );
    expect(jobId).not.toBeNull();

    await runJobBatch({ limit: 5 });

    const [job] = await db()
      .select()
      .from(backgroundJobs)
      .where(eq(backgroundJobs.id, jobId!));

    // Asserted on this job rather than on the batch's success count, which is
    // shared state: a count of one proves something ran, not that this did.
    // `lastError` is in the message because a bare "expected queued to be
    // succeeded" cannot say whether the job was never claimed or threw.
    expect(job.status, `job ${jobId} ended ${job.status}: ${job.lastError ?? 'no detail'}`).toBe(
      'succeeded'
    );
    // `completeJob` persists the handler summary into `last_error`, which
    // doubles as the job's diagnostic field. Confusing naming, but it is the
    // existing contract and not this phase's to change.
    const summaryJson = JSON.parse(job.lastError ?? '{}') as { driftRows?: number };
    expect(summaryJson.driftRows).toBe(1);
  });

  it('refuses to queue a duplicate while one is still pending', async () => {
    const { enqueue } = await import('@/core/jobs/queue');
    const { JOB_TYPES } = await import('@/core/jobs/types');

    const first = await enqueue(JOB_TYPES.RECONCILE_INVENTORY, {}, { uniqueKey: 'test:dup' });
    const second = await enqueue(JOB_TYPES.RECONCILE_INVENTORY, {}, { uniqueKey: 'test:dup' });

    expect(first).not.toBeNull();
    // The partial unique index covers queued/running only, so a recurring job
    // can be queued again after it completes — but not twice at once.
    expect(second).toBeNull();
  });

  it('leaves stock untouched when it runs twice over a drifted balance', async () => {
    const { enqueue } = await import('@/core/jobs/queue');
    const { runJobBatch } = await import('@/core/jobs/runner');
    const { JOB_TYPES } = await import('@/core/jobs/types');

    const f = await createInventoryFixture();
    await receiveStock({ variantId: f.variantId, quantity: 20 }, null);
    await db().update(inventory).set({ onHand: 25 }).where(eq(inventory.variantId, f.variantId));

    await enqueue(JOB_TYPES.RECONCILE_INVENTORY, {}, { uniqueKey: 'test:twice-a' });
    await runJobBatch({ limit: 5 });
    await enqueue(JOB_TYPES.RECONCILE_INVENTORY, {}, { uniqueKey: 'test:twice-b' });
    await runJobBatch({ limit: 5 });

    expect((await readBalance(f.variantId, f.warehouseId))!.onHand).toBe(25);
  });
});
