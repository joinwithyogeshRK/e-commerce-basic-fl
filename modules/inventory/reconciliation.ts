import { eq, sql } from 'drizzle-orm';
import { getDb } from '@/core/db/client';
import { inventory, inventoryMovements } from './schema';
import { log } from '@/core/observability/context';

/**
 * Inventory reconciliation.
 *
 * `inventory.on_hand` and `inventory.reserved` are running balances;
 * `inventory_movements` is the append-only ledger that produced them. If a bug
 * ever updates one without the other they diverge — and the only thing worse
 * than a stock bug is a stock bug nobody notices.
 *
 * This re-derives both balances from the ledger and REPORTS disagreements. It
 * does not repair them, and it must not: a balance and its ledger disagreeing
 * means something wrote stock incorrectly, and silently rewriting the balance
 * destroys the evidence needed to find what. Someone has to look.
 *
 * ── Two defects fixed in Phase 4 ───────────────────────────────────────────
 *
 * 1. The correlated subqueries read `m.variant_id = ${inventory.variantId}`,
 *    which drizzle renders as the UNQUALIFIED identifier `"variant_id"`.
 *    Inside `FROM inventory_movements m` that resolves to the INNER table, so
 *    the condition was `m.variant_id = m.variant_id` — always true. Every row
 *    was compared against the sum of the entire movements table. The
 *    references are now qualified via `${inventory}.variant_id`.
 *
 * 2. `ledgerOnHand` was computed and then never compared; the filter looked
 *    only at `reserved`. On-hand drift — the case that actually loses money —
 *    went undetected. Both are compared now.
 *
 * Together these meant the job could not detect a real discrepancy and would
 * have raised false ones the moment a second variant had any movement. No
 * automatic repair behaviour was built on top of it, which is fortunate.
 */

export type InventoryDrift = {
  variantId: string;
  warehouseId: string;
  balanceOnHand: number;
  ledgerOnHand: number;
  balanceReserved: number;
  ledgerReserved: number;
  onHandDrift: number;
  reservedDrift: number;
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
         WHERE m.variant_id = ${inventory}.variant_id
           AND m.warehouse_id = ${inventory}.warehouse_id
      ), 0)`,
      ledgerReserved: sql<number>`COALESCE((
        SELECT SUM(m.reserved_delta)::int FROM ${inventoryMovements} m
         WHERE m.variant_id = ${inventory}.variant_id
           AND m.warehouse_id = ${inventory}.warehouse_id
      ), 0)`,
    })
    .from(inventory)
    .where(variantId ? eq(inventory.variantId, variantId) : undefined);

  const drift = rows
    .map((r) => {
      const ledgerOnHand = Number(r.ledgerOnHand);
      const ledgerReserved = Number(r.ledgerReserved);
      return {
        ...r,
        ledgerOnHand,
        ledgerReserved,
        onHandDrift: r.balanceOnHand - ledgerOnHand,
        reservedDrift: r.balanceReserved - ledgerReserved,
      };
    })
    .filter((r) => r.onHandDrift !== 0 || r.reservedDrift !== 0);

  if (drift.length > 0) {
    log().error('inventory.reconciliation_drift', {
      count: drift.length,
      sample: drift.slice(0, 5),
    });
  } else {
    log().info('inventory.reconciliation_clean', { rowsChecked: rows.length });
  }

  return drift;
}
