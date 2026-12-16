import '@/core/config/load-env';
import { getDb, closeDb } from '@/core/db/client';
import { receiveStock } from '@/modules/inventory/stock-service';
import { productVariants, products } from '@/modules/catalog/schema';
import { inventory } from '@/modules/inventory/schema';
import { and, eq, isNull } from 'drizzle-orm';

/**
 * Receives opening stock for the development catalogue.
 *
 * Separate from `seed-catalog.ts` on purpose: that script deliberately leaves
 * inventory empty, because "no record" and "zero on hand" are different
 * claims and the catalogue has no business knowing which applies. Stock
 * arrives through a receipt, from a human, which is exactly what this does —
 * one `receiveStock` call per variant, so the balance and the immutable
 * movement ledger stay in agreement and the reconciliation job reports no
 * drift.
 *
 * It is development data. The quantities below are not a claim about anything
 * a business owns; they exist so the cart, reservation and checkout paths can
 * be exercised end to end against a deployed environment. Do not run this
 * against a database holding real trading stock.
 *
 * Receipts accumulate, so running this twice gives every variant twice the
 * stock. `--only-missing` receives into variants that have no inventory
 * record at all, which is what you want after adding products to a catalogue
 * that is already stocked.
 *
 *   npx tsx scripts/seed-stock.ts [quantity] [--only-missing]
 */
async function main() {
  const onlyMissing = process.argv.includes('--only-missing');
  const quantity = Number(process.argv.find((a) => /^\d+$/.test(a)) ?? 25);
  if (!Number.isInteger(quantity) || quantity < 1) {
    throw new Error(`quantity must be a positive integer, got: ${process.argv[2]}`);
  }

  const db = getDb();

  // Active variants of live products only — receiving stock against a draft
  // or archived product would create a balance nothing can sell.
  const rows = await db
    .select({ id: productVariants.id, sku: productVariants.sku })
    .from(productVariants)
    .innerJoin(products, eq(products.id, productVariants.productId))
    .where(
      and(
        eq(productVariants.isActive, true),
        eq(products.status, 'active'),
        isNull(products.deletedAt)
      )
    );

  // Variants that already have a balance, so `--only-missing` can skip them
  // rather than stacking a second receipt on top.
  const stocked = new Set(
    (await db.select({ variantId: inventory.variantId }).from(inventory)).map((r) => r.variantId)
  );

  const targets = onlyMissing ? rows.filter((r) => !stocked.has(r.id)) : rows;

  console.log(
    `[stock] receiving ${quantity} units into ${targets.length} variants` +
      (onlyMissing ? ` (${rows.length - targets.length} already stocked, skipped)` : '')
  );

  let received = 0;
  for (const variant of targets) {
    try {
      await receiveStock(
        {
          variantId: variant.id,
          quantity,
          reference: 'SEED-OPENING',
          note: 'Development opening stock (scripts/seed-stock.ts)',
        },
        // No session principal: this runs from a shell, not a request. The
        // audit row records it as a system action rather than inventing a user.
        null
      );
      received += 1;
    } catch (error) {
      console.error(`[stock] ${variant.sku} failed:`, (error as Error).message);
    }
  }

  console.log(`[stock] ${received}/${targets.length} variants stocked`);
  console.log('[stock] DEVELOPMENT DATA — not a record of real inventory');
  await closeDb();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
