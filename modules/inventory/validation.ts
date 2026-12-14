import { z } from 'zod';

/**
 * Inventory input contract.
 *
 * Quantities are integers only. A fractional unit of stock is meaningless for
 * everything Atlas & Oak sells, and accepting one would propagate a float
 * through the ledger. Bounds are deliberate: an unbounded quantity is a
 * typo away from a balance nobody can reconcile.
 */

const MAX_UNITS = 1_000_000;

export const quantitySchema = z
  .int()
  .min(1, 'Quantity must be at least 1.')
  .max(MAX_UNITS, `Quantity may not exceed ${MAX_UNITS.toLocaleString()}.`);

export const variantIdSchema = z.uuid();

/**
 * Receipt of stock the business now physically owns.
 *
 * `reference` is free text — a delivery note number, an invoice reference.
 * It identifies where a receipt came from without creating a supplier domain:
 * there is no supplier table, no supplier account and no purchase order.
 */
export const receiveStockSchema = z.object({
  variantId: variantIdSchema,
  quantity: quantitySchema,
  reference: z.string().trim().max(120).nullish(),
  note: z.string().trim().max(500).nullish(),
});

/**
 * Correction to a balance.
 *
 * `delta` is signed and non-zero: a correction that changes nothing is a
 * no-op that would still write a ledger row implying something happened.
 */
export const adjustStockSchema = z.object({
  variantId: variantIdSchema,
  delta: z
    .int()
    .min(-MAX_UNITS)
    .max(MAX_UNITS)
    .refine((v) => v !== 0, 'An adjustment of zero changes nothing.'),
  /**
   * Both are mandatory. An unexplained adjustment is indistinguishable from
   * a mistake six months later, and this ledger is the only record of why a
   * balance moved.
   */
  reason: z.enum(['stock_count', 'data_entry_error', 'found_stock', 'other']),
  note: z.string().trim().min(5, 'Explain the adjustment in at least 5 characters.').max(500),
});

/** Removal of stock that can no longer be sold. */
export const damageStockSchema = z.object({
  variantId: variantIdSchema,
  quantity: quantitySchema,
  note: z.string().trim().min(5, 'Explain what happened in at least 5 characters.').max(500),
});

/**
 * Threshold configuration.
 *
 * Both values are optional so one can be changed without restating the
 * other, but at least one must be present: an empty request would write an
 * audit entry describing a change that did not happen.
 *
 * Non-negative, because neither has a meaning below zero — a negative safety
 * stock would make `available` exceed `on_hand`, which the reservation path
 * would then honour.
 */
export const updateThresholdsSchema = z
  .object({
    variantId: variantIdSchema,
    safetyStock: z.int().min(0).max(MAX_UNITS).optional(),
    reorderPoint: z.int().min(0).max(MAX_UNITS).optional(),
  })
  .refine(
    (v) => v.safetyStock !== undefined || v.reorderPoint !== undefined,
    'Provide a safety stock, a reorder point, or both.'
  );

/* ------------------------------------------------------------------ *
 *  Queries
 * ------------------------------------------------------------------ */

export const inventoryListQuerySchema = z.object({
  q: z.string().trim().min(1).max(120).optional(),
  productId: z.uuid().optional(),
  lowStock: z.stringbool().default(false),
  sort: z.enum(['available_asc', 'available_desc', 'sku', 'product']).default('product'),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

export const MOVEMENT_REASONS = [
  'receipt',
  'reservation_hold',
  'reservation_release',
  'reservation_expiry',
  'order_commit',
  'order_cancel',
  'return_restock',
  'manual_adjustment',
  'shrinkage',
] as const;

export const movementListQuerySchema = z.object({
  variantId: z.uuid().optional(),
  productId: z.uuid().optional(),
  sku: z.string().trim().min(1).max(80).optional(),
  reason: z.enum(MOVEMENT_REASONS).optional(),
  /** Inclusive date bounds, ISO-8601. */
  from: z.iso.datetime().optional(),
  to: z.iso.datetime().optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export type ReceiveStockInput = z.infer<typeof receiveStockSchema>;
export type AdjustStockInput = z.infer<typeof adjustStockSchema>;
export type DamageStockInput = z.infer<typeof damageStockSchema>;
export type UpdateThresholdsInput = z.infer<typeof updateThresholdsSchema>;
export type InventoryListQuery = z.infer<typeof inventoryListQuerySchema>;
export type MovementListQuery = z.infer<typeof movementListQuerySchema>;
