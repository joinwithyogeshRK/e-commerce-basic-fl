import { and, eq, isNull, sql } from 'drizzle-orm';
import type { Tx } from '@/core/db/client';
import { withTransaction } from '@/core/db/transaction';
import { AppError } from '@/core/errors/app-error';
import { log } from '@/core/observability/context';
import type { SessionPrincipal } from '@/core/security/session';
import { recordAudit } from '@/modules/platform/audit-service';
import { productVariants, products } from '@/modules/catalog/schema';
import { inventory, inventoryMovements } from './schema';
import { getBalance, resolvePrimaryWarehouseId } from './availability';
import type { AdjustStockInput, DamageStockInput, ReceiveStockInput } from './validation';

/**
 * Stock-changing operations.
 *
 * Three rules hold for every function in this file:
 *
 *  1. The balance update and its ledger movement commit in ONE transaction.
 *     A balance without its movement is undetectable drift; a movement
 *     without its balance is a lie about what happened.
 *  2. Every balance change is an atomic conditional UPDATE, never a
 *     read-then-write. Two administrators receiving stock at the same instant
 *     must both be counted, and a removal must re-check its precondition
 *     against the row as it is at write time, not as it was at read time.
 *  3. Nothing here touches `reserved`. Reservations belong to
 *     `reservation-service.ts` and only the customer flow moves them. Removing
 *     damaged stock never releases a customer's hold — it is refused instead.
 *
 * Idempotency is applied at the HTTP boundary by `route()`, which leases the
 * Idempotency-Key before the handler runs, so a retried receipt replays the
 * first result rather than adding stock twice.
 */

type Actor = SessionPrincipal | null;

export type StockOperationResult = {
  variantId: string;
  warehouseId: string;
  sku: string;
  onHand: number;
  reserved: number;
  safetyStock: number;
  available: number;
  movementId: string;
};

/**
 * Confirms the variant is a real, live, purchasable thing before stock is
 * attached to it. Receiving against a deleted variant would create a balance
 * nothing can ever sell.
 */
async function requireVariant(variantId: string, tx: Tx) {
  const [variant] = await tx
    .select({
      id: productVariants.id,
      sku: productVariants.sku,
      productTitle: products.title,
      productDeletedAt: products.deletedAt,
    })
    .from(productVariants)
    .innerJoin(products, eq(products.id, productVariants.productId))
    .where(and(eq(productVariants.id, variantId), isNull(productVariants.deletedAt)))
    .limit(1);

  if (!variant) throw AppError.notFound('variant');
  if (variant.productDeletedAt) {
    throw AppError.validation('That variant belongs to a deleted product.');
  }
  return variant;
}

/** Reads the row back inside the same transaction, after the change. */
async function balanceAfter(variantId: string, warehouseId: string, tx: Tx) {
  const row = await getBalance(variantId, warehouseId, tx);
  if (!row) throw AppError.internal('Inventory balance vanished mid-transaction.');
  return row;
}

async function writeMovement(
  values: {
    variantId: string;
    warehouseId: string;
    onHandDelta: number;
    reservedDelta: number;
    reason: 'receipt' | 'manual_adjustment' | 'shrinkage';
    referenceType: string | null;
    referenceId: string | null;
    actorUserId: string | null;
    note: string | null;
  },
  tx: Tx
): Promise<string> {
  const [movement] = await tx
    .insert(inventoryMovements)
    .values(values)
    .returning({ id: inventoryMovements.id });
  return movement.id;
}

/* ------------------------------------------------------------------ *
 *  Receipt
 * ------------------------------------------------------------------ */

/**
 * Records stock the business has physically received.
 *
 * The balance row is created and incremented by a single
 * `INSERT … ON CONFLICT DO UPDATE`. That matters for concurrency: two
 * simultaneous receipts for a variant with no balance row would both try to
 * insert, and the loser of the unique index would otherwise fail. Here the
 * loser falls through to the UPDATE branch and its units are still counted.
 *
 * The increment is `inventory.on_hand + excluded.on_hand`, evaluated by
 * Postgres against the committed row, so concurrent receipts cannot lose an
 * update between them.
 */
export async function receiveStock(
  input: ReceiveStockInput,
  actor: Actor
): Promise<StockOperationResult> {
  return withTransaction(
    async (tx) => {
      const variant = await requireVariant(input.variantId, tx);
      const warehouseId = await resolvePrimaryWarehouseId(tx);

      await tx
        .insert(inventory)
        .values({
          variantId: input.variantId,
          warehouseId,
          onHand: input.quantity,
          reserved: 0,
        })
        .onConflictDoUpdate({
          target: [inventory.variantId, inventory.warehouseId],
          set: {
            onHand: sql`${inventory.onHand} + excluded.on_hand`,
            updatedAt: new Date(),
          },
        });

      const movementId = await writeMovement(
        {
          variantId: input.variantId,
          warehouseId,
          onHandDelta: input.quantity,
          reservedDelta: 0,
          reason: 'receipt',
          referenceType: input.reference ? 'receipt_reference' : null,
          referenceId: null,
          actorUserId: actor?.userId ?? null,
          note: [input.reference, input.note].filter(Boolean).join(' — ') || null,
        },
        tx
      );

      const balance = await balanceAfter(input.variantId, warehouseId, tx);

      await recordAudit(
        {
          action: 'inventory.stock.received',
          resourceType: 'inventory',
          resourceId: input.variantId,
          changes: {
            sku: variant.sku,
            quantity: input.quantity,
            onHandAfter: balance.onHand,
            reference: input.reference ?? null,
          },
          actor,
        },
        tx
      );

      log().info('inventory.received', {
        variantId: input.variantId,
        sku: variant.sku,
        quantity: input.quantity,
        onHand: balance.onHand,
      });

      return { variantId: input.variantId, warehouseId, sku: variant.sku, ...balance, movementId };
    },
    { name: 'inventory.receiveStock' }
  );
}

/* ------------------------------------------------------------------ *
 *  Adjustment
 * ------------------------------------------------------------------ */

/**
 * Applies a signed correction to a balance.
 *
 * A decrease is guarded in the WHERE clause rather than checked beforehand:
 *
 *     UPDATE inventory SET on_hand = on_hand + :delta
 *      WHERE … AND on_hand + :delta >= reserved
 *
 * Postgres re-evaluates that predicate against the committed row after any
 * concurrent writer releases its lock, so an adjustment cannot push on_hand
 * below stock already promised to a customer, and two concurrent decreases
 * cannot both pass a check that only one of them can satisfy. Zero rows
 * updated is the authoritative refusal.
 *
 * `on_hand + delta >= reserved` also implies `>= 0`, since reserved is never
 * negative. The CHECK constraints remain the backstop.
 */
export async function adjustStock(
  input: AdjustStockInput,
  actor: Actor
): Promise<StockOperationResult> {
  return withTransaction(
    async (tx) => {
      const variant = await requireVariant(input.variantId, tx);
      const warehouseId = await resolvePrimaryWarehouseId(tx);

      const before = await getBalance(input.variantId, warehouseId, tx);

      if (!before) {
        // An adjustment corrects a known balance. Creating one here would
        // make "correction" indistinguishable from "receipt" in the ledger.
        if (input.delta < 0) {
          throw AppError.validation(
            'No stock is tracked for this variant yet, so there is nothing to reduce. Record a receipt instead.'
          );
        }
        throw AppError.validation(
          'No stock is tracked for this variant yet. Record a receipt to establish the opening balance.'
        );
      }

      const updated = await tx
        .update(inventory)
        .set({
          onHand: sql`${inventory.onHand} + ${input.delta}`,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(inventory.variantId, input.variantId),
            eq(inventory.warehouseId, warehouseId),
            sql`${inventory.onHand} + ${input.delta} >= ${inventory.reserved}`
          )
        )
        .returning({ id: inventory.id });

      if (updated.length === 0) {
        throw AppError.conflict(
          `That adjustment would leave on-hand stock below the ${before.reserved} unit(s) already reserved for customers.`,
          {
            requestedDelta: input.delta,
            onHand: before.onHand,
            reserved: before.reserved,
            minimumAllowedDelta: before.reserved - before.onHand,
          }
        );
      }

      const movementId = await writeMovement(
        {
          variantId: input.variantId,
          warehouseId,
          onHandDelta: input.delta,
          reservedDelta: 0,
          reason: 'manual_adjustment',
          referenceType: 'adjustment_reason',
          referenceId: null,
          actorUserId: actor?.userId ?? null,
          note: `${input.reason}: ${input.note}`,
        },
        tx
      );

      const balance = await balanceAfter(input.variantId, warehouseId, tx);

      await recordAudit(
        {
          action: 'inventory.stock.adjusted',
          resourceType: 'inventory',
          resourceId: input.variantId,
          changes: {
            sku: variant.sku,
            delta: input.delta,
            reason: input.reason,
            note: input.note,
            onHandBefore: before.onHand,
            onHandAfter: balance.onHand,
          },
          actor,
        },
        tx
      );

      log().info('inventory.adjusted', {
        variantId: input.variantId,
        sku: variant.sku,
        delta: input.delta,
        reason: input.reason,
        onHand: balance.onHand,
      });

      return { variantId: input.variantId, warehouseId, sku: variant.sku, ...balance, movementId };
    },
    { name: 'inventory.adjustStock' }
  );
}

/* ------------------------------------------------------------------ *
 *  Damaged / unsellable stock
 * ------------------------------------------------------------------ */

/**
 * Removes stock that can no longer be sold, as `shrinkage`.
 *
 * Kept separate from `adjustStock` even though both decrease `on_hand`: the
 * ledger reason is what later tells the business whether a balance fell
 * because of breakage or because a count was wrong, and collapsing the two
 * would destroy that distinction permanently.
 *
 * It refuses rather than releasing reservations. A customer's hold is a
 * promise; the correct response to not having the goods is to cancel that
 * order explicitly, through the order flow, not to have stock disappear from
 * underneath it.
 */
export async function recordDamagedStock(
  input: DamageStockInput,
  actor: Actor
): Promise<StockOperationResult> {
  return withTransaction(
    async (tx) => {
      const variant = await requireVariant(input.variantId, tx);
      const warehouseId = await resolvePrimaryWarehouseId(tx);

      const before = await getBalance(input.variantId, warehouseId, tx);
      if (!before) {
        throw AppError.validation('No stock is tracked for this variant, so none can be written off.');
      }

      const updated = await tx
        .update(inventory)
        .set({
          onHand: sql`${inventory.onHand} - ${input.quantity}`,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(inventory.variantId, input.variantId),
            eq(inventory.warehouseId, warehouseId),
            // Unreserved stock only. Re-evaluated under lock, so two
            // concurrent write-offs cannot jointly eat a reservation.
            sql`${inventory.onHand} - ${input.quantity} >= ${inventory.reserved}`
          )
        )
        .returning({ id: inventory.id });

      if (updated.length === 0) {
        const sellable = Math.max(0, before.onHand - before.reserved);
        throw AppError.conflict(
          `Only ${sellable} unit(s) are unreserved. Writing off ${input.quantity} would take stock ` +
            `already promised to a customer; cancel those orders first if the goods are gone.`,
          {
            requested: input.quantity,
            onHand: before.onHand,
            reserved: before.reserved,
            maximumRemovable: sellable,
          }
        );
      }

      const movementId = await writeMovement(
        {
          variantId: input.variantId,
          warehouseId,
          onHandDelta: -input.quantity,
          reservedDelta: 0,
          reason: 'shrinkage',
          referenceType: 'damage_report',
          referenceId: null,
          actorUserId: actor?.userId ?? null,
          note: input.note,
        },
        tx
      );

      const balance = await balanceAfter(input.variantId, warehouseId, tx);

      await recordAudit(
        {
          action: 'inventory.stock.written_off',
          resourceType: 'inventory',
          resourceId: input.variantId,
          changes: {
            sku: variant.sku,
            quantity: input.quantity,
            note: input.note,
            onHandBefore: before.onHand,
            onHandAfter: balance.onHand,
          },
          actor,
        },
        tx
      );

      log().warn('inventory.written_off', {
        variantId: input.variantId,
        sku: variant.sku,
        quantity: input.quantity,
        onHand: balance.onHand,
      });

      return { variantId: input.variantId, warehouseId, sku: variant.sku, ...balance, movementId };
    },
    { name: 'inventory.recordDamagedStock' }
  );
}
