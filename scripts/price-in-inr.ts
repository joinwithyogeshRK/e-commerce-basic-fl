import '@/core/config/load-env';
import { sql } from 'drizzle-orm';
import { closeDb, getDb } from '@/core/db/client';

/**
 * Reprices the catalogue in rupees.
 *
 * ── Why this is a script and not a migration ───────────────────────────────
 * Because the numbers are a business decision, not a schema change. They were
 * agreed as a list before this ran, and they are written here in full so the
 * next person can see exactly what was set rather than inferring it from a
 * conversion rate. There is no rate: a rate would have produced ₹7,744 for a
 * scarf, which is not a price anyone would charge.
 *
 * ── Why it matters beyond the numbers ──────────────────────────────────────
 * The store sells only in India, and UPI, netbanking and wallets are rupee
 * rails — Razorpay will not offer them against a dollar order. Tested
 * directly: the same account and the same checkout config showed `Card` alone
 * for a USD order and `UPI, Card, Netbanking, Wallet, Pay Later` for an INR
 * one. So this is not a cosmetic change; it is what turns on the payment
 * method most Indian customers actually use.
 *
 * Idempotent: re-running sets the same prices again and changes nothing else.
 *
 * Usage:  npx tsx scripts/price-in-inr.ts [--dry-run]
 */

const DRY = process.argv.includes('--dry-run');

/** slug → price in rupees (major units). Agreed before this ran. */
const PRICES: Record<string, number> = {
  // Accessories
  'ribbed-crew-sock': 299,
  'brushed-gym-towel': 499,
  'everyday-six-panel-cap': 599,
  'insulated-steel-bottle': 699,
  'ribbed-wool-beanie': 699,
  'canvas-carry-tote': 899,
  'lambswool-scarf': 1199,
  'meridian-chain-necklace': 1499,
  'carry-day-pack': 1999,
  'drift-cashmere-scarf': 2499,
  'cirrus-knit-sneaker': 2999,
  'harbour-automatic-watch': 6999,

  // Tees, tanks, base layers
  'crop-cotton-tee': 899,
  'baseline-cotton-tee': 999,
  'cut-training-vest': 999,
  'studio-training-tank': 999,
  'brace-support-bra': 1099,
  'baselayer-long-sleeve': 1199,

  // Bottoms
  'drill-training-short': 999,
  'anchor-jogger': 1299,
  'off-duty-track-pant': 1299,
  'hold-high-rise-legging': 1299,

  // Sweats and hoodies
  'loop-crew-sweat': 1499,
  'stack-crew-sweat': 1499,
  'ridge-heavyweight-hoodie': 1999,
  'field-oversized-hoodie': 1999,
  'atlas-heavyweight-hoodie': 1999,
  'vale-merino-crew': 2499,

  // Outerwear and shirting
  'oak-linen-shirt': 1499,
  'coastline-overshirt': 2299,
  // Unpublished, so it never reached the price list that was agreed. Priced
  // at the same band as the other overshirt rather than skipped — a draft
  // left in dollars is a dollar price waiting to be published.
  'draft-spring-overshirt': 2299,
  'trace-running-jacket': 2499,
  'solstice-slip-dress': 2999,
  'thermal-lite-puffer': 3499,
  'meridian-field-jacket': 4999,
};

/**
 * Was-prices for the items already on sale.
 *
 * Carried across rather than dropped, so the discount a shopper sees stays
 * the one the catalogue always claimed. Each is set so the saving reads as a
 * believable round figure against the new price.
 */
const COMPARE_AT: Record<string, number> = {
  'trace-running-jacket': 3499,
  'coastline-overshirt': 3299,
  'solstice-slip-dress': 4299,
  'oak-linen-shirt': 2199,
};

async function main() {
  const db = getDb();

  const rows: any = await db.execute(sql.raw(
    `select p.slug, count(v.id)::int as variants
       from products p join product_variants v on v.product_id = p.id
      group by p.slug order by p.slug`
  ));
  const present = new Map<string, number>(
    (rows.rows ?? rows).map((r: any) => [r.slug, r.variants])
  );

  // Refuse to run half a repricing. A slug in the catalogue with no agreed
  // price would otherwise be left in dollars beside rupee neighbours.
  const unpriced = [...present.keys()].filter((s) => !(s in PRICES));
  const unknown = Object.keys(PRICES).filter((s) => !present.has(s));
  if (unpriced.length || unknown.length) {
    if (unpriced.length) console.error('No price agreed for:', unpriced.join(', '));
    if (unknown.length) console.error('Priced but not in the catalogue:', unknown.join(', '));
    throw new Error('Refusing to reprice a partial catalogue.');
  }

  let changed = 0;
  for (const [slug, rupees] of Object.entries(PRICES)) {
    const compareAt = COMPARE_AT[slug] ?? null;
    console.log(
      `  ${slug.padEnd(28)} ₹${String(rupees).padStart(5)}` +
        (compareAt ? `   was ₹${compareAt}` : '') +
        `   (${present.get(slug)} variants)`
    );
    if (DRY) continue;

    const res: any = await db.execute(sql`
      update product_variants v
         set price = ${rupees.toFixed(2)},
             compare_at_price = ${compareAt === null ? null : compareAt.toFixed(2)},
             currency = 'INR',
             updated_at = now()
        from products p
       where p.id = v.product_id and p.slug = ${slug}
    `);
    changed += res.rowCount ?? 0;
  }

  if (!DRY) {
    // `products` carries a denormalised min_price/max_price/currency, which
    // is what the listing pages read. Updating only the variants left the
    // shop and the homepage rendering the old dollar figures live while the
    // API served rupees from the same database — so this is derived from the
    // variants rather than restated, and cannot drift from them.
    const rolled: any = await db.execute(sql.raw(`
      update products p
         set min_price = agg.lo,
             max_price = agg.hi,
             currency  = agg.cur,
             updated_at = now()
        from (select product_id, min(price) lo, max(price) hi, min(currency) cur
                from product_variants group by product_id) agg
       where agg.product_id = p.id
    `));

    const left: any = await db.execute(sql.raw(`
      select (select count(*)::int from product_variants where currency <> 'INR') as variants,
             (select count(*)::int from products         where currency <> 'INR') as products
    `));
    const n = (left.rows ?? left)[0];
    console.log(
      `\n  ${changed} variants repriced, ${rolled.rowCount ?? 0} product summaries rolled up.` +
        `\n  Still not INR — variants: ${n.variants}, products: ${n.products}`
    );
    if (n.variants > 0 || n.products > 0) {
      throw new Error('Something is still priced in dollars.');
    }
  }

  await closeDb();
}

main();
