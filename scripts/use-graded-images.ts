import '@/core/config/load-env';
import { existsSync } from 'node:fs';
import { like, sql } from 'drizzle-orm';
import { closeDb, getDb } from '@/core/db/client';
import { productImages } from '@/modules/catalog/schema';

/**
 * Points product imagery at the graded copies.
 *
 * `scripts/grade-catalogue-images.mjs` writes to `public/catalog/graded/`
 * and leaves the originals alone, so this is the switch between the two.
 * Reversible: `--revert` points everything back.
 *
 * Only rewrites rows whose graded file actually exists on disk, so a
 * half-finished grade cannot leave the storefront pointing at 404s.
 *
 *   npx tsx scripts/use-graded-images.ts
 *   npx tsx scripts/use-graded-images.ts --revert
 */
const REVERT = process.argv.includes('--revert');

async function main() {
  const db = getDb();

  const rows = await db
    .select({ id: productImages.id, url: productImages.url })
    .from(productImages)
    .where(like(productImages.url, '/catalog/%'));

  let changed = 0;
  let skipped = 0;

  for (const row of rows) {
    const isGraded = row.url.startsWith('/catalog/graded/');
    if (REVERT === !isGraded) continue;

    const base = row.url.replace('/catalog/graded/', '').replace('/catalog/', '');
    const next = REVERT ? `/catalog/${base}` : `/catalog/graded/${base}`;

    if (!existsSync(`public${next}`)) {
      skipped++;
      continue;
    }

    await db.update(productImages).set({ url: next }).where(sql`${productImages.id} = ${row.id}`);
    changed++;
  }

  console.log(
    `  ${changed} image rows now point at ${REVERT ? 'originals' : 'graded copies'}` +
      (skipped ? `, ${skipped} skipped (no file on disk)` : '')
  );
}

main()
  .then(() => closeDb())
  .then(() => process.exit(0))
  .catch(async (error) => {
    console.error(error);
    await closeDb().catch(() => {});
    process.exit(1);
  });
