import { and, eq, sql, type SQL } from 'drizzle-orm';
import { getDb, type Executor } from '@/core/db/client';
import { AppError } from '@/core/errors/app-error';
import { inventory, warehouses } from './schema';

/**
 * The one definition of sellable stock.
 *
 *   AVAILABLE TO SELL = on_hand - reserved - safety_stock, floored at zero
 *
 * `reserveStock` already encodes this in its atomic conditional UPDATE. Every
 * other surface — the admin inventory list, the low-stock view, the storefront
 * — reads it from here instead of rewriting the arithmetic, because an
 * availability that means one thing at checkout and another on screen is how a
 * customer gets told something is in stock and then refused at payment.
 *
 * Expressed as SQL rather than computed in JavaScript so it can be filtered,
 * sorted and aggregated by the database.
 */

/** `available` for a single `inventory` row. */
export const availableSql: SQL<number> = sql<number>`GREATEST(${inventory.onHand} - ${inventory.reserved} - ${inventory.safetyStock}, 0)`;

/** `available` summed across warehouses, for grouped queries. */
export const availableSumSql: SQL<number> = sql<number>`COALESCE(SUM(GREATEST(${inventory.onHand} - ${inventory.reserved} - ${inventory.safetyStock}, 0)), 0)::int`;

/**
 * Low-stock predicate.
 *
 * `reorder_point` is the level at which the business should reorder, compared
 * against sellable availability rather than raw on-hand: stock already
 * promised to a customer cannot be sold again, so counting it would hide a
 * shortage until the orders ship.
 *
 * `reorder_point > 0` is part of the predicate because the column defaults to
 * 0. Without it every variant with nothing left would be "low stock" whether
 * or not anyone configured a threshold, and the view would be noise.
 */
export const lowStockSql: SQL<unknown> = sql`${inventory.reorderPoint} > 0 AND GREATEST(${inventory.onHand} - ${inventory.reserved} - ${inventory.safetyStock}, 0) <= ${inventory.reorderPoint}`;

/**
 * Resolves the warehouse that stock operations act on.
 *
 * Atlas & Oak runs one warehouse. Rather than guess when that stops being
 * true, this refuses: picking "the first active warehouse" would silently
 * route a receipt to an arbitrary site the day a second one is created, and
 * nobody would notice until a stock count disagreed.
 *
 * Multi-warehouse operations are deliberately out of scope. When they arrive,
 * this function is the single place that changes — callers pass no warehouse
 * today, so adding one is additive.
 */
export type PrimaryWarehouse = {
  id: string;
  code: string;
  name: string;
  city: string | null;
  countryCode: string;
};

async function activeWarehouses(exec: Executor): Promise<PrimaryWarehouse[]> {
  const db = exec as ReturnType<typeof getDb>;
  return db
    .select({
      id: warehouses.id,
      code: warehouses.code,
      name: warehouses.name,
      city: warehouses.city,
      countryCode: warehouses.countryCode,
    })
    .from(warehouses)
    .where(eq(warehouses.isActive, true))
    .orderBy(warehouses.code);
}

/** The resolved warehouse, including the name an operator recognises. */
export async function resolvePrimaryWarehouse(
  exec: Executor = getDb()
): Promise<PrimaryWarehouse> {
  const active = await activeWarehouses(exec);

  if (active.length === 0) {
    throw AppError.validation(
      'No active warehouse exists. Create one before recording stock. (npm run db:seed creates "AO-MAIN".)'
    );
  }

  if (active.length > 1) {
    throw AppError.conflict(
      'More than one active warehouse exists, so the destination for this stock is ambiguous. ' +
        'Multi-warehouse operations are not implemented; deactivate the extra warehouses or ' +
        'extend resolvePrimaryWarehouse with an explicit primary.',
      { warehouses: active.map((w) => w.code) }
    );
  }

  return active[0];
}

export async function resolvePrimaryWarehouseId(exec: Executor = getDb()): Promise<string> {
  return (await resolvePrimaryWarehouse(exec)).id;
}

/**
 * Non-throwing variant for read-only surfaces.
 *
 * The admin inventory screen must be able to SHOW that warehouse resolution
 * is misconfigured — that is the moment an operator most needs the page — so
 * it asks for a description rather than letting the refusal become a 500.
 * Write paths keep using the throwing version: a receipt with no unambiguous
 * destination must fail, not degrade.
 */
export type WarehouseStatus =
  | { ok: true; warehouse: PrimaryWarehouse }
  | { ok: false; reason: 'none' | 'ambiguous'; candidates: string[]; message: string };

export async function describePrimaryWarehouse(
  exec: Executor = getDb()
): Promise<WarehouseStatus> {
  const active = await activeWarehouses(exec);

  if (active.length === 0) {
    return {
      ok: false,
      reason: 'none',
      candidates: [],
      message:
        'No active warehouse exists. Stock operations are unavailable until one is created.',
    };
  }

  if (active.length > 1) {
    return {
      ok: false,
      reason: 'ambiguous',
      candidates: active.map((w) => `${w.code} — ${w.name}`),
      message:
        'More than one warehouse is active, so stock operations are refused rather than sent ' +
        'to an arbitrary site. Deactivate all but one.',
    };
  }

  return { ok: true, warehouse: active[0] };
}

/** Balance row for one (variant, warehouse), or null when none is tracked. */
export async function getBalance(
  variantId: string,
  warehouseId: string,
  exec: Executor = getDb()
) {
  const db = exec as ReturnType<typeof getDb>;
  const [row] = await db
    .select({
      id: inventory.id,
      onHand: inventory.onHand,
      reserved: inventory.reserved,
      safetyStock: inventory.safetyStock,
      reorderPoint: inventory.reorderPoint,
      available: availableSql,
    })
    .from(inventory)
    .where(and(eq(inventory.variantId, variantId), eq(inventory.warehouseId, warehouseId)))
    .limit(1);

  return row ? { ...row, available: Number(row.available) } : null;
}
