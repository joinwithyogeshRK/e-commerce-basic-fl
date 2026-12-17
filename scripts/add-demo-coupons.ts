import '@/core/config/load-env';
import { sql } from 'drizzle-orm';
import { closeDb, getDb } from '@/core/db/client';
import { coupons } from '@/modules/platform/schema';
import { minor } from '@/core/money';

/**
 * Demo discount codes.
 *
 * Additive and idempotent: skips any code that already exists, so it is safe
 * to run twice and safe against a catalogue in use.
 *
 * These are fabricated terms for a walkthrough. A real promotion is a
 * commercial decision — what it costs, who may use it, when it ends — and
 * belongs to the business, not to a seed script.
 *
 *   npx tsx scripts/add-demo-coupons.ts
 */
const DEMO = [
  {
    code: 'WELCOME10',
    description: '10% off your first order',
    discountType: 'percentage' as const,
    discountValue: 1000, // basis points
    minSpend: null,
    maxDiscount: minor(5_000),
    currency: 'USD',
    usageLimit: null,
    perUserLimit: 1,
    endsAt: null,
  },
  {
    code: 'FREESHIP',
    description: 'Free delivery, no minimum',
    discountType: 'free_shipping' as const,
    discountValue: 0,
    minSpend: null,
    maxDiscount: null,
    currency: 'USD',
    usageLimit: null,
    perUserLimit: 3,
    endsAt: null,
  },
  {
    code: 'LAYER25',
    description: '25% off when you spend $200',
    discountType: 'percentage' as const,
    discountValue: 2500,
    minSpend: minor(20_000),
    maxDiscount: minor(10_000),
    currency: 'USD',
    usageLimit: 200,
    perUserLimit: 1,
    endsAt: null,
  },
];

async function main() {
  const db = getDb();
  let added = 0;

  for (const c of DEMO) {
    const inserted = await db
      .insert(coupons)
      .values({ ...c, isActive: 1, startsAt: new Date() })
      .onConflictDoNothing()
      .returning({ code: coupons.code });

    if (inserted.length > 0) {
      console.log(`  + ${c.code}  ${c.description}`);
      added += 1;
    } else {
      console.log(`  = ${c.code} already exists`);
    }
  }

  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(coupons);
  console.log(`\n  ${added} added. ${n} codes total.`);
  console.log('  FABRICATED DEMO TERMS — replace before trading.\n');
}

main()
  .then(() => closeDb())
  .then(() => process.exit(0))
  .catch(async (e) => {
    console.error(e);
    await closeDb().catch(() => {});
    process.exit(1);
  });
