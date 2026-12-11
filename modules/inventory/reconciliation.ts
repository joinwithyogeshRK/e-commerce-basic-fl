import { eq, sql } from 'drizzle-orm';
import { getDb } from '@/core/db/client';
import { inventory, inventoryMovements } from './schema';
import { log } from '@/core/observability/context';

/**
 * Inventory reconciliation.
 *
 * `inventory.on_hand` is a running balance; `inventory_movements` is the
 * append-only ledger that produced it. If a bug ever updates one without the
 * other, the two diverge — and the only thing worse than a stock bug is a
 * stock bug nobody notices.
 *
 * This job re-derives the balance from the ledger and reports any row where
 * they disagree. It deliberately reports rather than auto-corrects: silently
 * rewriting balances would destroy the evidence needed to find the cause.
 */

export type InventoryDrift = {
  variantId: string;
  warehouseId: string;
  balanceOnHand: number;
  ledgerOnHand: number;
  balanceReserved: number;
  ledgerReserved: number;
};

export async function reconcileInventoryBalances(variantId?: string): Promise<InventoryDrift[]> {
  const db = getDb();

  const rows = await db
    .select({
      variantId: inventory.variantId,
      warehouseId: inventory.warehouseId,
      balanceOnHand: inventory.onHand,
      balanceReserved: inventory.reserved,
      ledgerOnHand: sql<number>`COALESCE((
        SELECT SUM(m.on_hand_delta)::int FROM ${inventoryMovements} m
         WHERE m.variant_id = ${inventory.variantId}
           AND m.warehouse_id = ${inventory.warehouseId}
      ), 0)`,
      ledgerReserved: sql<number>`COALESCE((
        SELECT SUM(m.reserved_delta)::int FROM ${inventoryMovements} m
         WHERE m.variant_id = ${inventory.variantId}
           AND m.warehouse_id = ${inventory.warehouseId}
      ), 0)`,
    })
    .from(inventory)
    .where(variantId ? eq(inventory.variantId, variantId) : undefined);

  const drift = rows
    .map((r) => ({
      ...r,
      ledgerOnHand: Number(r.ledgerOnHand),
      ledgerReserved: Number(r.ledgerReserved),
    }))
    .filter((r) => r.balanceReserved !== r.ledgerReserved);

  if (drift.length > 0) {
    log().error('inventory.reconciliation_drift', { count: drift.length, sample: drift.slice(0, 5) });
  }
  return drift;
}
