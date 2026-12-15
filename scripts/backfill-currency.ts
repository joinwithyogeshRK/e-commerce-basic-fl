import '@/core/config/load-env';
import { eq, isNull, and, sql } from 'drizzle-orm';
import { closeDb, getDb } from '@/core/db/client';
import { withTransaction } from '@/core/db/transaction';
import { recomputeProductPricing } from '@/modules/catalog/pricing';
import { productVariants, products } from '@/modules/catalog/schema';

/**
 * Repairs currency drift left behind by the bug fixed in this commit.
 *
 *   npx tsx scripts/backfill-currency.ts            report only
 *   npx tsx scripts/backfill-currency.ts --apply    repair
 *
 * Two kinds of drift exist, and they are repaired in opposite directions on
 * purpose:
 *
 *  1. A variant whose currency differs from its product's. `ensureDefaultVariant`
 *     never read `products.currency`, so an option-less product got the column
 *     default ('INR') on a variant whose price was written as a USD figure.
 *     The PRODUCT is the authority here — it is what the seed declared and
 *     what `assertVariantCurrency` now enforces on write — so the variant is
 *     aligned to it. The amount is never touched: this relabels a row that was
 *     always meant to carry the product's currency, it does not convert or
 *     reprice anything.
 *
 *  2. A product whose currency disagrees with its variants once (1) is done.
 *     `recomputeProductPricing` now derives the field, so re-running it is the
 *     repair. It is a no-op where nothing drifted.
 *
 * Reporting is the default because this rewrites money labels. Run it, read
 * what it says it will do, then pass --apply.
 */

async function main() {
  const apply = process.argv.includes('--apply');
  const d = getDb();

  const drifted = await d
    .select({
      variantId: productVariants.id,
      sku: productVariants.sku,
      price: productVariants.price,
      variantCurrency: productVariants.currency,
      productId: products.id,
      productSlug: products.slug,
      productCurrency: products.currency,
    })
    .from(productVariants)
    .innerJoin(products, eq(products.id, productVariants.productId))
    .where(
      and(isNull(productVariants.deletedAt), sql`${productVariants.currency} <> ${products.currency}`)
    );

  console.log(apply ? '[currency] repairing' : '[currency] reporting only (pass --apply)');
  console.log(`[currency] ${drifted.length} variant(s) disagree with their product`);

  for (const r of drifted) {
    console.log(
      `   ${r.sku} (${r.productSlug}): variant ${r.variantCurrency} ${r.price} -> product currency ${r.productCurrency}`
    );
  }

  if (!apply) {
    await closeDb();
    return;
  }

  const touched = new Set<string>();
  for (const r of drifted) {
    await d
      .update(productVariants)
      .set({ currency: r.productCurrency })
      .where(eq(productVariants.id, r.variantId));
    touched.add(r.productId);
  }

  // Re-derive the denormalised field for every product, not just the touched
  // ones: a product could have drifted without any variant disagreeing with
  // the value it is about to be given.
  const all = await d.select({ id: products.id }).from(products).where(isNull(products.deletedAt));
  for (const p of all) {
    await withTransaction((tx) => recomputeProductPricing(p.id, tx), {
      name: 'catalog.backfillCurrency',
    });
  }

  console.log(`[currency] ${drifted.length} variant(s) aligned, ${all.length} product(s) recomputed`);

  const left = await d
    .select({ sku: productVariants.sku })
    .from(productVariants)
    .innerJoin(products, eq(products.id, productVariants.productId))
    .where(
      and(isNull(productVariants.deletedAt), sql`${productVariants.currency} <> ${products.currency}`)
    );
  if (left.length > 0) {
    throw new Error(`${left.length} variant(s) still disagree after the repair.`);
  }
  console.log('[currency] verified clean');
  await closeDb();
}

main().catch(async (e) => {
  console.error('[currency] failed:', e instanceof Error ? e.message : e);
  await closeDb().catch(() => {});
  process.exit(1);
});
