import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import { eq } from 'drizzle-orm';
import {
  createInventoryFixture,
  db,
  ensureRoles,
  readBalance,
  readMovements,
  resetDatabase,
  signedInAs,
  teardown,
} from '../helpers/db';
import { receiveStock } from '@/modules/inventory/stock-service';
import { updateStockThresholds } from '@/modules/inventory/threshold-service';
import { reserveStock } from '@/modules/inventory/reservation-service';
import {
  describePrimaryWarehouse,
  resolvePrimaryWarehouse,
} from '@/modules/inventory/availability';
import {
  getInventorySummary,
  listInventory,
  listUntrackedVariants,
} from '@/modules/inventory/repository';
import { inventoryListQuerySchema } from '@/modules/inventory/validation';
import { warehouses } from '@/modules/inventory/schema';
import { auditLogs } from '@/modules/platform/schema';
import { productVariants } from '@/modules/catalog/schema';
import { ROLES } from '@/core/security/rbac';

beforeAll(ensureRoles);
beforeEach(resetDatabase);
afterAll(teardown);

const listQuery = (over: Record<string, unknown> = {}) => ({
  ...inventoryListQuerySchema.parse({}),
  ...over,
});

async function stocked(quantity: number) {
  const f = await createInventoryFixture();
  await receiveStock({ variantId: f.variantId, quantity }, null);
  return f;
}

/* ------------------------------------------------------------------ *
 *  Threshold configuration
 * ------------------------------------------------------------------ */

describe('updating thresholds', () => {
  it('sets safety stock', async () => {
    const f = await stocked(10);
    const result = await updateStockThresholds({ variantId: f.variantId, safetyStock: 3 }, null);

    expect(result.safetyStock).toBe(3);
    expect((await readBalance(f.variantId, f.warehouseId))!.safetyStock).toBe(3);
  });

  it('sets the reorder point', async () => {
    const f = await stocked(10);
    const result = await updateStockThresholds({ variantId: f.variantId, reorderPoint: 5 }, null);

    expect(result.reorderPoint).toBe(5);
    expect((await readBalance(f.variantId, f.warehouseId))!.reorderPoint).toBe(5);
  });

  it('sets both at once', async () => {
    const f = await stocked(10);
    const result = await updateStockThresholds(
      { variantId: f.variantId, safetyStock: 2, reorderPoint: 4 },
      null
    );
    expect([result.safetyStock, result.reorderPoint]).toEqual([2, 4]);
  });

  it('leaves the other value alone when only one is supplied', async () => {
    const f = await stocked(10);
    await updateStockThresholds({ variantId: f.variantId, safetyStock: 2, reorderPoint: 4 }, null);
    const result = await updateStockThresholds({ variantId: f.variantId, safetyStock: 7 }, null);

    expect(result.safetyStock).toBe(7);
    expect(result.reorderPoint).toBe(4);
  });

  it('accepts zero, which disables the low-stock flag', async () => {
    const f = await stocked(1);
    await updateStockThresholds({ variantId: f.variantId, reorderPoint: 5 }, null);
    expect((await listInventory(listQuery({ lowStock: true }))).items).toHaveLength(1);

    await updateStockThresholds({ variantId: f.variantId, reorderPoint: 0 }, null);
    expect((await listInventory(listQuery({ lowStock: true }))).items).toHaveLength(0);
  });

  it('refuses a variant with no balance row', async () => {
    const f = await createInventoryFixture();
    await expect(
      updateStockThresholds({ variantId: f.variantId, safetyStock: 1 }, null)
    ).rejects.toThrow(/Record a receipt/i);
  });

  it('refuses an unknown variant', async () => {
    await createInventoryFixture();
    await expect(
      updateStockThresholds(
        { variantId: '00000000-0000-7000-8000-000000000000', safetyStock: 1 },
        null
      )
    ).rejects.toThrow();
  });

  it('is idempotent — applying the same values twice changes nothing', async () => {
    const f = await stocked(10);
    const first = await updateStockThresholds(
      { variantId: f.variantId, safetyStock: 3, reorderPoint: 5 },
      null
    );
    const second = await updateStockThresholds(
      { variantId: f.variantId, safetyStock: 3, reorderPoint: 5 },
      null
    );
    expect(second).toEqual(first);
  });
});

/* ------------------------------------------------------------------ *
 *  Thresholds are not stock
 * ------------------------------------------------------------------ */

describe('threshold changes do not touch stock', () => {
  it('leaves on-hand and reserved untouched', async () => {
    const f = await stocked(10);
    await reserveStock({
      lines: [{ variantId: f.variantId, warehouseId: f.warehouseId, quantity: 4 }],
    });

    const before = await readBalance(f.variantId, f.warehouseId);
    await updateStockThresholds({ variantId: f.variantId, safetyStock: 3, reorderPoint: 6 }, null);
    const after = await readBalance(f.variantId, f.warehouseId);

    expect(after!.onHand).toBe(before!.onHand);
    expect(after!.reserved).toBe(before!.reserved);
  });

  it('writes no stock movement', async () => {
    const f = await stocked(10);
    const before = await readMovements(f.variantId);

    await updateStockThresholds({ variantId: f.variantId, safetyStock: 3, reorderPoint: 6 }, null);

    const after = await readMovements(f.variantId);
    expect(after).toHaveLength(before.length);
    // The ledger models physical change only; no reason describes a setting.
    expect(after.every((m) => m.reason !== 'manual_adjustment')).toBe(true);
  });

  it('records an audit entry with the before and after values', async () => {
    const f = await stocked(10);
    await updateStockThresholds({ variantId: f.variantId, safetyStock: 3, reorderPoint: 6 }, null);

    const logs = await db().select().from(auditLogs).where(eq(auditLogs.resourceId, f.variantId));
    const entry = logs.find((l) => l.action === 'inventory.thresholds.updated');

    expect(entry).toBeDefined();
    const changes = entry!.changes as {
      safetyStock: { from: number; to: number };
      reorderPoint: { from: number; to: number };
    };
    expect(changes.safetyStock).toEqual({ from: 0, to: 3 });
    expect(changes.reorderPoint).toEqual({ from: 0, to: 6 });
  });

  it('records the acting administrator', async () => {
    const { userId } = await signedInAs(ROLES.ADMIN);
    const f = await stocked(10);
    const { getPrincipalForTest } = await import('../helpers/principal');
    const actor = await getPrincipalForTest(userId);

    await updateStockThresholds({ variantId: f.variantId, safetyStock: 1 }, actor);

    const logs = await db().select().from(auditLogs).where(eq(auditLogs.resourceId, f.variantId));
    const entry = logs.find((l) => l.action === 'inventory.thresholds.updated');
    expect(entry!.actorUserId).toBe(userId);
    expect(entry!.createdAt).toBeInstanceOf(Date);
  });
});

/* ------------------------------------------------------------------ *
 *  Availability reacts immediately
 * ------------------------------------------------------------------ */

describe('availability and low stock react immediately', () => {
  it('reduces sellable availability when safety stock rises', async () => {
    const f = await stocked(10);
    expect((await listInventory(listQuery())).items[0].available).toBe(10);

    await updateStockThresholds({ variantId: f.variantId, safetyStock: 4 }, null);
    expect((await listInventory(listQuery())).items[0].available).toBe(6);
  });

  it('never drives availability below zero', async () => {
    const f = await stocked(2);
    const result = await updateStockThresholds({ variantId: f.variantId, safetyStock: 50 }, null);
    expect(result.available).toBe(0);
    expect((await listInventory(listQuery())).items[0].available).toBe(0);
  });

  it('flips low-stock status as soon as the reorder point is raised', async () => {
    const f = await stocked(10);
    expect((await listInventory(listQuery())).items[0].isLowStock).toBe(false);

    const raised = await updateStockThresholds({ variantId: f.variantId, reorderPoint: 10 }, null);
    expect(raised.isLowStock).toBe(true);
    expect((await listInventory(listQuery())).items[0].isLowStock).toBe(true);
    expect((await getInventorySummary()).lowStock).toBe(1);
  });

  it('flips low-stock status through safety stock alone', async () => {
    const f = await stocked(10);
    await updateStockThresholds({ variantId: f.variantId, reorderPoint: 3 }, null);
    expect((await listInventory(listQuery())).items[0].isLowStock).toBe(false);

    // 10 on hand, 8 held back: 2 sellable, which is below the threshold of 3.
    await updateStockThresholds({ variantId: f.variantId, safetyStock: 8 }, null);
    expect((await listInventory(listQuery())).items[0].isLowStock).toBe(true);
  });

  it('is reflected consistently by the service result and the list', async () => {
    const f = await stocked(10);
    const result = await updateStockThresholds(
      { variantId: f.variantId, safetyStock: 3, reorderPoint: 5 },
      null
    );
    const [row] = (await listInventory(listQuery())).items;

    expect(row.available).toBe(result.available);
    expect(row.safetyStock).toBe(result.safetyStock);
    expect(row.reorderPoint).toBe(result.reorderPoint);
    expect(row.isLowStock).toBe(result.isLowStock);
  });
});

/* ------------------------------------------------------------------ *
 *  Authorization
 * ------------------------------------------------------------------ */

describe('threshold authorization', () => {
  const BASE = 'http://localhost:3000';
  const noParams = { params: Promise.resolve({}) };

  function request(body: unknown, cookie?: string) {
    const headers = new Headers({ 'content-type': 'application/json' });
    if (cookie) headers.set('cookie', cookie);
    return new NextRequest(`${BASE}/api/v1/admin/inventory/thresholds`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify(body),
    });
  }

  async function patch(body: unknown, cookie?: string) {
    const { PATCH } = await import('@/app/api/v1/admin/inventory/thresholds/route');
    return PATCH(request(body, cookie), noParams);
  }

  it('rejects an anonymous caller', async () => {
    const f = await stocked(10);
    const res = await patch({ variantId: f.variantId, safetyStock: 5 });

    expect(res.status).toBe(401);
    expect((await readBalance(f.variantId, f.warehouseId))!.safetyStock).toBe(0);
  });

  it('rejects a customer', async () => {
    const { cookie } = await signedInAs(ROLES.CUSTOMER);
    const f = await stocked(10);
    const res = await patch({ variantId: f.variantId, safetyStock: 5 }, cookie);

    expect(res.status).toBe(403);
    expect((await readBalance(f.variantId, f.warehouseId))!.safetyStock).toBe(0);
  });

  it('rejects a catalog manager — reading stock is not configuring it', async () => {
    const { cookie } = await signedInAs(ROLES.CATALOG_MANAGER);
    const f = await stocked(10);
    const res = await patch({ variantId: f.variantId, safetyStock: 5 }, cookie);

    expect(res.status).toBe(403);
    expect((await readBalance(f.variantId, f.warehouseId))!.safetyStock).toBe(0);
  });

  it('allows an administrator', async () => {
    const { cookie } = await signedInAs(ROLES.ADMIN);
    const f = await stocked(10);
    const res = await patch({ variantId: f.variantId, safetyStock: 5, reorderPoint: 2 }, cookie);

    expect(res.status).toBe(200);
    const payload = await res.json();
    expect(payload.data.safetyStock).toBe(5);
    expect(payload.data.available).toBe(5);
  });

  it('rejects negative values', async () => {
    const { cookie } = await signedInAs(ROLES.ADMIN);
    const f = await stocked(10);

    expect((await patch({ variantId: f.variantId, safetyStock: -1 }, cookie)).status).toBe(422);
    expect((await patch({ variantId: f.variantId, reorderPoint: -5 }, cookie)).status).toBe(422);
    expect((await readBalance(f.variantId, f.warehouseId))!.safetyStock).toBe(0);
  });

  it('rejects fractional values', async () => {
    const { cookie } = await signedInAs(ROLES.ADMIN);
    const f = await stocked(10);
    expect((await patch({ variantId: f.variantId, safetyStock: 1.5 }, cookie)).status).toBe(422);
  });

  it('rejects a request that sets nothing', async () => {
    const { cookie } = await signedInAs(ROLES.ADMIN);
    const f = await stocked(10);
    expect((await patch({ variantId: f.variantId }, cookie)).status).toBe(422);
  });
});

/* ------------------------------------------------------------------ *
 *  Primary warehouse visibility
 * ------------------------------------------------------------------ */

describe('primary warehouse visibility', () => {
  it('describes the single active warehouse by name', async () => {
    await createInventoryFixture();
    const status = await describePrimaryWarehouse();

    expect(status.ok).toBe(true);
    if (status.ok) {
      expect(status.warehouse.name).toBe('Primary');
      expect(status.warehouse.code).toBe('AO-TEST');
      expect(status.warehouse.city).toBe('Mumbai');
    }
  });

  it('reports — rather than throws — when no warehouse is active', async () => {
    const status = await describePrimaryWarehouse();
    expect(status.ok).toBe(false);
    if (!status.ok) {
      expect(status.reason).toBe('none');
      expect(status.message).toMatch(/No active warehouse/i);
    }
  });

  it('reports ambiguity and names the candidates', async () => {
    await db().insert(warehouses).values([
      { code: 'AO-A', name: 'Mumbai Main' },
      { code: 'AO-B', name: 'Delhi Annexe' },
    ]);

    const status = await describePrimaryWarehouse();
    expect(status.ok).toBe(false);
    if (!status.ok) {
      expect(status.reason).toBe('ambiguous');
      expect(status.candidates).toEqual(['AO-A — Mumbai Main', 'AO-B — Delhi Annexe']);
    }
  });

  it('still refuses on the write path when ambiguous', async () => {
    await db().insert(warehouses).values([
      { code: 'AO-A', name: 'Mumbai Main' },
      { code: 'AO-B', name: 'Delhi Annexe' },
    ]);
    await expect(resolvePrimaryWarehouse()).rejects.toThrow(/More than one active warehouse/i);
  });

  it('still refuses on the write path when none exists', async () => {
    await expect(resolvePrimaryWarehouse()).rejects.toThrow(/No active warehouse/i);
  });

  it('ignores deactivated warehouses when resolving', async () => {
    await db().insert(warehouses).values([
      { code: 'AO-A', name: 'Mumbai Main' },
      { code: 'AO-B', name: 'Closed Site', isActive: false },
    ]);

    const warehouse = await resolvePrimaryWarehouse();
    expect(warehouse.name).toBe('Mumbai Main');
  });
});

/* ------------------------------------------------------------------ *
 *  Tracked vs untracked
 * ------------------------------------------------------------------ */

describe('tracked and untracked variants', () => {
  it('counts a received variant as tracked and the rest as untracked', async () => {
    const f = await createInventoryFixture({ variants: 3 });
    await receiveStock({ variantId: f.variants[0].id, quantity: 5 }, null);

    const summary = await getInventorySummary();
    expect(summary.trackedVariants).toBe(1);
    expect(summary.untrackedVariants).toBe(2);
  });

  it('does not treat untracked as out of stock', async () => {
    const f = await createInventoryFixture({ variants: 3 });
    await receiveStock({ variantId: f.variants[0].id, quantity: 5 }, null);

    const summary = await getInventorySummary();
    // Out of stock counts TRACKED variants with nothing sellable. The two
    // untracked variants have unknown stock and must not be counted here.
    expect(summary.outOfStock).toBe(0);
  });

  it('counts a tracked variant with nothing left as out of stock, not untracked', async () => {
    const f = await stocked(5);
    await updateStockThresholds({ variantId: f.variantId, safetyStock: 5 }, null);

    const summary = await getInventorySummary();
    expect(summary.trackedVariants).toBe(1);
    expect(summary.untrackedVariants).toBe(0);
    expect(summary.outOfStock).toBe(1);
  });

  it('keeps the untracked count and the untracked list in agreement', async () => {
    const f = await createInventoryFixture({ variants: 3 });
    await receiveStock({ variantId: f.variants[0].id, quantity: 5 }, null);

    const summary = await getInventorySummary();
    const list = await listUntrackedVariants(100);
    expect(summary.untrackedVariants).toBe(list.length);
  });

  it('excludes a deactivated variant from untracked, in both count and list', async () => {
    const f = await createInventoryFixture({ variants: 3 });
    await receiveStock({ variantId: f.variants[0].id, quantity: 5 }, null);

    await db()
      .update(productVariants)
      .set({ isActive: false })
      .where(eq(productVariants.id, f.variants[1].id));

    const summary = await getInventorySummary();
    const list = await listUntrackedVariants(100);

    expect(summary.untrackedVariants).toBe(1);
    expect(list).toHaveLength(1);
    expect(list[0].variantId).toBe(f.variants[2].id);
  });

  it('receiving stock moves a variant from untracked to tracked', async () => {
    const f = await createInventoryFixture({ variants: 2 });
    expect((await getInventorySummary()).untrackedVariants).toBe(2);

    await receiveStock({ variantId: f.variants[0].id, quantity: 1 }, null);

    const summary = await getInventorySummary();
    expect(summary.untrackedVariants).toBe(1);
    expect(summary.trackedVariants).toBe(1);
  });
});
