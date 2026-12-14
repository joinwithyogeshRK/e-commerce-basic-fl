import { and, eq, isNull } from 'drizzle-orm';
import type { Tx } from '@/core/db/client';
import { withTransaction } from '@/core/db/transaction';
import { AppError } from '@/core/errors/app-error';
import { log } from '@/core/observability/context';
import type { SessionPrincipal } from '@/core/security/session';
import { recordAudit } from '@/modules/platform/audit-service';
import { productVariants, products } from '@/modules/catalog/schema';
import { inventory } from './schema';
import { getBalance, resolvePrimaryWarehouseId } from './availability';
import type { UpdateThresholdsInput } from './validation';

/**
 * Stock threshold configuration.
 *
 * `safety_stock` and `reorder_point` are settings, not stock. They change
 * what the business considers sellable and when it should reorder; they do
 * not change how many physical units exist.
 *
 * ── Why no ledger movement is written ─────────────────────────────────────
 * `inventory_movements` records changes to PHYSICAL stock: every row carries
 * `on_hand_delta` and `reserved_delta`, and `reconcileInventoryBalances`
 * re-derives the balances by summing them. A threshold change has a delta of
 * zero on both, so a movement row would say that nothing happened — noise in
 * the ledger an operator has to scroll past, and a row the reconciliation job
 * would have to ignore.
 *
 * The movement reason enum also models no such event: `receipt`,
 * `manual_adjustment`, `shrinkage`, the reservation and order reasons — every
 * one of them is a physical change. Inventing a tenth reason to describe a
 * configuration edit would change what the ledger means.
 *
 * The change is therefore recorded in `audit_logs`, which is exactly the
 * infrastructure for "who changed which setting, when, from what to what",
 * and is written in the same transaction as the update.
 *
 * This file never touches `on_hand` or `reserved`.
 */

type Actor = SessionPrincipal | null;

export type ThresholdUpdateResult = {
  variantId: string;
  warehouseId: string;
  sku: string;
  onHand: number;
  reserved: number;
  safetyStock: number;
  reorderPoint: number;
  available: number;
  /** Whether the variant is at or below its reorder point after the change. */
  isLowStock: boolean;
};

async function requireVariant(variantId: string, tx: Tx) {
  const [variant] = await tx
    .select({
      id: productVariants.id,
      sku: productVariants.sku,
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

/**
 * Sets safety stock and/or reorder point for a tracked variant.
 *
 * Requires an existing balance row: a threshold on a variant that has never
 * been received would configure something that does not exist, and the
 * inventory screen reports such variants as untracked rather than as zero.
 *
 * Absolute values, not deltas — so applying the same request twice leaves the
 * same state. That is why this needs no idempotency key: it is idempotent by
 * construction, unlike a receipt, which adds.
 */
export async function updateStockThresholds(
  input: UpdateThresholdsInput,
  actor: Actor
): Promise<ThresholdUpdateResult> {
  return withTransaction(
    async (tx) => {
      const variant = await requireVariant(input.variantId, tx);
      const warehouseId = await resolvePrimaryWarehouseId(tx);

      const before = await getBalance(input.variantId, warehouseId, tx);
      if (!before) {
        throw AppError.validation(
          'No stock is tracked for this variant yet. Record a receipt before configuring thresholds.'
        );
      }

      const values: { safetyStock?: number; reorderPoint?: number; updatedAt: Date } = {
        updatedAt: new Date(),
      };
      if (input.safetyStock !== undefined) values.safetyStock = input.safetyStock;
      if (input.reorderPoint !== undefined) values.reorderPoint = input.reorderPoint;

      await tx
        .update(inventory)
        .set(values)
        .where(
          and(eq(inventory.variantId, input.variantId), eq(inventory.warehouseId, warehouseId))
        );

      const after = await getBalance(input.variantId, warehouseId, tx);
      if (!after) throw AppError.internal('Inventory balance vanished mid-transaction.');

      // Availability is re-read from the same SQL definition the reservation
      // path uses, so a raised safety stock reduces what is sellable the
      // instant this commits.
      const isLowStock = after.reorderPoint > 0 && after.available <= after.reorderPoint;

      await recordAudit(
        {
          action: 'inventory.thresholds.updated',
          resourceType: 'inventory',
          resourceId: input.variantId,
          changes: {
            sku: variant.sku,
            safetyStock: { from: before.safetyStock, to: after.safetyStock },
            reorderPoint: { from: before.reorderPoint, to: after.reorderPoint },
            // Recorded so the audit trail shows the physical stock was not
            // touched, which is the question someone will ask of this entry.
            onHand: after.onHand,
            reserved: after.reserved,
            availableAfter: after.available,
          },
          actor,
        },
        tx
      );

      log().info('inventory.thresholds_updated', {
        variantId: input.variantId,
        sku: variant.sku,
        safetyStock: after.safetyStock,
        reorderPoint: after.reorderPoint,
        available: after.available,
        isLowStock,
      });

      return {
        variantId: input.variantId,
        warehouseId,
        sku: variant.sku,
        onHand: after.onHand,
        reserved: after.reserved,
        safetyStock: after.safetyStock,
        reorderPoint: after.reorderPoint,
        available: after.available,
        isLowStock,
      };
    },
    { name: 'inventory.updateStockThresholds' }
  );
}
