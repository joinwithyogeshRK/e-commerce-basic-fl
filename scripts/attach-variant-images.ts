import '@/core/config/load-env';
import { getDb, closeDb } from '@/core/db/client';
import { sql } from 'drizzle-orm';

/**
 * Gives every colour of every product a photograph of its own.
 *
 * The catalogue models variant imagery (`product_images.variant_id`), but the
 * seed never populates it, so choosing a colour on the product page could not
 * change the picture — the feature existed in the schema and nowhere else.
 *
 * One image per COLOUR, not per variant: a garment in five sizes is five rows
 * of the same photograph, and attaching the shot to one of them means four
 * sizes show nothing. `toSelectableVariants` resolves by swatch value for the
 * same reason.
 *
 * Development data. The images are licensed placeholders of other people's
 * clothes (see public/ATTRIBUTION.md) and are assigned round-robin, so a
 * colour called "Sand" is not wearing sand. Replace them with real product
 * photography before trading.
 *
 *   npx tsx scripts/attach-variant-images.ts [--apply]
 */

/** Pool of catalogue photographs to draw from. */
const POOL = [
  '/catalog/hoodie-onyx.jpg',
  '/catalog/hoodie-shadow.jpg',
  '/catalog/jacket-storm.jpg',
  '/catalog/jacket-night.jpg',
  '/catalog/crew-ash.jpg',
  '/catalog/tee-slate.jpg',
  '/catalog/tee-street.jpg',
  '/catalog/pant-tactical.jpg',
  '/catalog/compression-vault.jpg',
  '/catalog/short-grit.jpg',
];

type Row = {
  productId: string;
  slug: string;
  title: string;
  variantId: string;
  colour: string;
  hasImage: boolean;
};

async function main() {
  const apply = process.argv.includes('--apply');
  const db = getDb();

  const { rows } = (await db.execute(sql`
    SELECT
      p.id          AS "productId",
      p.slug        AS "slug",
      p.title       AS "title",
      v.id          AS "variantId",
      v.options->>'color' AS "colour",
      EXISTS (
        SELECT 1 FROM product_images i WHERE i.variant_id = v.id
      )             AS "hasImage"
    FROM product_variants v
    JOIN products p ON p.id = v.product_id
    WHERE v.options ? 'color'
      AND v.is_active = true
      AND p.deleted_at IS NULL
    ORDER BY p.slug, v.options->>'color', v.position, v.id
  `)) as unknown as { rows: Row[] };

  /** colour groups, keyed product+colour, in catalogue order. */
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    const key = `${row.productId}:${row.colour}`;
    (groups.get(key) ?? groups.set(key, []).get(key)!).push(row);
  }

  const missing = [...groups.entries()].filter(([, members]) => !members.some((m) => m.hasImage));

  console.log(
    `[variant-images] ${groups.size} colour group(s); ${groups.size - missing.length} already have a photograph`
  );

  if (missing.length === 0) {
    console.log('[variant-images] nothing to do');
    await closeDb();
    return;
  }

  for (const [, members] of missing) {
    console.log(`   ${members[0].slug} / ${members[0].colour} — no image`);
  }

  if (!apply) {
    console.log('[variant-images] reporting only (pass --apply)');
    await closeDb();
    return;
  }

  let attached = 0;
  let pick = 0;
  for (const [, members] of missing) {
    // Hang it off the first variant of the group. Which one does not matter —
    // resolution is by colour — but being deterministic keeps re-runs stable.
    const target = members[0];
    const url = POOL[pick++ % POOL.length];

    await db.execute(sql`
      INSERT INTO product_images (id, product_id, variant_id, url, alt, role, is_primary, position)
      VALUES (
        gen_random_uuid(),
        ${target.productId},
        ${target.variantId},
        ${url},
        ${`${target.title} in ${target.colour}`},
        'gallery',
        false,
        COALESCE((SELECT MAX(position) + 1 FROM product_images WHERE product_id = ${target.productId}), 0)
      )
    `);
    attached += 1;
  }

  console.log(`[variant-images] attached ${attached} photograph(s)`);

  // Verify rather than assume: every colour group must now resolve.
  const { rows: after } = (await db.execute(sql`
    SELECT COUNT(*)::int AS "n"
    FROM (
      SELECT p.id, v.options->>'color' AS colour
      FROM product_variants v
      JOIN products p ON p.id = v.product_id
      WHERE v.options ? 'color' AND v.is_active = true AND p.deleted_at IS NULL
      GROUP BY p.id, v.options->>'color'
      HAVING NOT bool_or(EXISTS (SELECT 1 FROM product_images i WHERE i.variant_id = v.id))
    ) AS still_missing
  `)) as unknown as { rows: { n: number }[] };

  if (after[0].n > 0) {
    throw new Error(`[variant-images] ${after[0].n} colour group(s) still have no image`);
  }
  console.log('[variant-images] verified: every colour resolves to a photograph');

  await closeDb();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
