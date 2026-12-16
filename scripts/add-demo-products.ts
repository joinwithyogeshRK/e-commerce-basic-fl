import '@/core/config/load-env';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { closeDb, getDb } from '@/core/db/client';
import { withTransaction } from '@/core/db/transaction';
import { fromNumericString } from '@/core/money';
import {
  brands,
  categories,
  collectionProducts,
  collections,
  productAttributeValues,
  productAttributes,
  productCategories,
  productImages,
  productVariants,
  products,
} from '@/modules/catalog/schema';
import { recomputeProductPricing } from '@/modules/catalog/pricing';
import { publishProduct } from '@/modules/catalog/product-service';

/**
 * Adds demo products to an existing catalogue. **Never removes anything.**
 *
 * ── Why this is not `seed-catalog.ts` ─────────────────────────────────────
 * That script opens with `truncate … restart identity cascade` across
 * products, variants, images, categories and brands. Run against a database
 * that has orders in it, the cascade reaches `order_items` and takes the
 * order history with it. It is the right tool for a scratch local database
 * and a loaded gun anywhere else.
 *
 * This one only inserts, and skips any slug that already exists, so it is
 * safe to run twice and safe to run against a catalogue somebody is using.
 *
 * ── What it writes ────────────────────────────────────────────────────────
 * Fabricated products with stock photography. Every price, fibre and fit
 * below is invented to fill a storefront for a client walkthrough; none of it
 * describes a garment ATLASCO sells, and the photographs are other people's
 * clothes (see `public/ATTRIBUTION.md`). That is fine for a demo and not fine
 * for trading, which is why it says so on the way in and on the way out.
 *
 * Usage:
 *   npm run demo:products -- --dry-run
 *   npm run demo:products -- --confirm
 */

const DRY = process.argv.includes('--dry-run');
const CONFIRMED = process.argv.includes('--confirm');
const CURRENCY = 'USD';
const SIZES = ['XS', 'S', 'M', 'L', 'XL'];

type Variant = {
  sku: string;
  price: string;
  compareAt?: string;
  color: string;
  colorHex: string;
  size: string;
  image: string;
};

type DemoProduct = {
  slug: string;
  title: string;
  shortDescription: string;
  description: string;
  type: 'apparel' | 'accessory';
  categoryPath: string;
  collections?: string[];
  attributes?: Record<string, string>;
  image: string;
  colors: { name: string; hex: string; image: string }[];
  price: string;
  compareAt?: string;
  skuPrefix: string;
  /**
   * Overrides the XS–XL matrix. A cap, a bottle and a towel do not come in
   * five sizes, and a storefront offering "Insulated Steel Bottle — XL" is
   * the sort of detail that tells a client nobody looked at the data.
   */
  sizes?: string[];
};

/** Colour × size matrix — the normal shape for apparel here. */
function matrix(p: DemoProduct): Variant[] {
  const out: Variant[] = [];
  const sizes = p.sizes ?? SIZES;
  for (const color of p.colors) {
    for (const size of sizes) {
      out.push({
        sku: `${p.skuPrefix}-${color.name.replace(/\s+/g, '').toUpperCase().slice(0, 4)}-${size.replace(/\s+/g, '').toUpperCase()}`,
        price: p.price,
        compareAt: p.compareAt,
        color: color.name,
        colorHex: color.hex,
        size,
        image: color.image,
      });
    }
  }
  return out;
}

/* ------------------------------------------------------------------ *
 *  Categories this adds, if absent
 * ------------------------------------------------------------------ */

const NEW_CATEGORIES: { slug: string; name: string; parent?: string; position: number }[] = [
  { slug: 'mens-training', name: 'Training', parent: 'men', position: 4 },
  { slug: 'mens-bottoms', name: 'Bottoms', parent: 'men', position: 5 },
  { slug: 'womens-training', name: 'Training', parent: 'women', position: 2 },
  { slug: 'womens-bottoms', name: 'Bottoms', parent: 'women', position: 3 },
  { slug: 'womens-outerwear', name: 'Outerwear', parent: 'women', position: 4 },
  { slug: 'bags', name: 'Bags', parent: 'accessories', position: 1 },
  { slug: 'headwear', name: 'Headwear', parent: 'accessories', position: 2 },
];

const NEW_COLLECTIONS = [
  { slug: 'training-essentials', title: 'Training Essentials', description: 'Built for the work.' },
  { slug: 'everyday-layers', title: 'Everyday Layers', description: 'Worn on and off the floor.' },
];

/* ------------------------------------------------------------------ *
 *  The products
 * ------------------------------------------------------------------ */

const img = (f: string) => `/catalog/${f}.jpg`;

const DEMO: DemoProduct[] = [
  /* ---- Men's ---- */
  {
    slug: 'ridge-heavyweight-hoodie',
    title: 'Ridge Heavyweight Hoodie',
    shortDescription: 'Brushed loopback, cut to layer.',
    description:
      'A heavyweight hood in brushed loopback cotton with a relaxed shoulder and a ribbed hem that holds its shape. Garment-dyed, so the colour sits deep rather than on the surface.',
    type: 'apparel',
    categoryPath: 'mens-knitwear',
    collections: ['everyday-layers', 'winter-essentials'],
    attributes: { material: '80% cotton, 20% recycled polyester', care: 'Machine wash cold', fit: 'Relaxed' },
    image: img('m-hoodie-slate'),
    colors: [
      { name: 'Slate', hex: '#8A8D91', image: img('m-hoodie-slate') },
      { name: 'Sand', hex: '#B9A58C', image: img('m-hoodie-sand') },
    ],
    price: '138.00',
    skuPrefix: 'AO-RHOOD',
  },
  {
    slug: 'baseline-cotton-tee',
    title: 'Baseline Cotton Tee',
    shortDescription: 'The plain one, done properly.',
    description:
      'A mid-weight cotton tee with a set-in sleeve and a neckband that will not twist in the wash. Cut straight through the body so it sits clean under a layer.',
    type: 'apparel',
    categoryPath: 'mens-training',
    collections: ['everyday-layers'],
    attributes: { material: '100% combed cotton', care: 'Machine wash cold', fit: 'Regular' },
    image: img('m-tee-black'),
    colors: [
      { name: 'Black', hex: '#111111', image: img('m-tee-black') },
      { name: 'White', hex: '#F2F2F2', image: img('m-tee-white') },
    ],
    price: '48.00',
    skuPrefix: 'AO-BTEE',
  },
  {
    slug: 'stack-crew-sweat',
    title: 'Stack Crew Sweat',
    shortDescription: 'A crew neck with no opinions.',
    description:
      'Loopback cotton, ribbed collar, dropped shoulder. Nothing printed on it and nothing to undo — a layer that gets out of the way.',
    type: 'apparel',
    categoryPath: 'mens-knitwear',
    collections: ['everyday-layers'],
    attributes: { material: '100% cotton loopback', care: 'Machine wash cold', fit: 'Relaxed' },
    image: img('m-crew-navy'),
    colors: [{ name: 'Navy', hex: '#1E2A3A', image: img('m-crew-navy') }],
    price: '98.00',
    skuPrefix: 'AO-SCREW',
  },
  {
    slug: 'drill-training-short',
    title: 'Drill Training Short',
    shortDescription: 'Seven-inch, zip pocket, no liner.',
    description:
      'A woven training short with a gusseted inseam so it moves with a squat rather than against it. One zip pocket on the right hip, flat drawcord, no liner.',
    type: 'apparel',
    categoryPath: 'mens-training',
    collections: ['training-essentials'],
    attributes: { material: '88% recycled polyester, 12% elastane', care: 'Machine wash cold', fit: 'Regular' },
    image: img('m-short-training'),
    colors: [{ name: 'Black', hex: '#111111', image: img('m-short-training') }],
    price: '68.00',
    skuPrefix: 'AO-DSHORT',
  },
  {
    slug: 'anchor-jogger',
    title: 'Anchor Jogger',
    shortDescription: 'Tapered, cuffed, brushed inside.',
    description:
      'A brushed-back jogger with a tapered leg and a ribbed cuff that sits on the ankle. Two side pockets and one zip pocket at the back.',
    type: 'apparel',
    categoryPath: 'mens-bottoms',
    collections: ['everyday-layers'],
    attributes: { material: '80% cotton, 20% polyester', care: 'Machine wash cold', fit: 'Tapered' },
    image: img('m-jogger-grey'),
    colors: [{ name: 'Grey Marl', hex: '#9A9A9A', image: img('m-jogger-grey') }],
    price: '108.00',
    skuPrefix: 'AO-AJOG',
  },
  {
    slug: 'coastline-overshirt',
    title: 'Coastline Overshirt',
    shortDescription: 'A shirt with a jacket’s weight.',
    description:
      'Cut as a shirt and weighted like a jacket, in a tight cotton twill that breaks in rather than wears out. Chest pockets, horn-look buttons, square hem.',
    type: 'apparel',
    categoryPath: 'mens-outerwear',
    collections: ['everyday-layers'],
    attributes: { material: '100% cotton twill', care: 'Machine wash cold', fit: 'Regular' },
    image: img('m-jacket-shell'),
    colors: [{ name: 'Black', hex: '#111111', image: img('m-jacket-shell') }],
    price: '185.00',
    compareAt: '240.00',
    skuPrefix: 'AO-COVER',
  },
  {
    slug: 'thermal-lite-puffer',
    title: 'Thermal Lite Puffer',
    shortDescription: 'Packs down, holds warmth.',
    description:
      'A light puffer with a recycled shell and a baffle pattern that keeps the fill where it is useful. Packs into its own left-hand pocket.',
    type: 'apparel',
    categoryPath: 'mens-outerwear',
    collections: ['winter-essentials'],
    attributes: { material: 'Recycled polyester shell and fill', care: 'Machine wash cold, tumble low', fit: 'Regular' },
    image: img('m-jacket-puffer'),
    colors: [{ name: 'Black', hex: '#111111', image: img('m-jacket-puffer') }],
    price: '245.00',
    skuPrefix: 'AO-TPUFF',
  },
  {
    slug: 'cut-training-vest',
    title: 'Cut Training Vest',
    shortDescription: 'Dropped arm, open through the shoulder.',
    description:
      'A training vest with a dropped armhole and a longer back hem so it stays put overhead. Ribbed binding at the neck and arm.',
    type: 'apparel',
    categoryPath: 'mens-training',
    collections: ['training-essentials'],
    attributes: { material: '60% cotton, 40% modal', care: 'Machine wash cold', fit: 'Regular' },
    image: img('m-vest-training'),
    colors: [{ name: 'Black', hex: '#111111', image: img('m-vest-training') }],
    price: '52.00',
    skuPrefix: 'AO-CVEST',
  },
  {
    slug: 'baselayer-long-sleeve',
    title: 'Baselayer Long Sleeve',
    shortDescription: 'Close to the skin, nothing to catch.',
    description:
      'A close-fitting long sleeve with flatlocked seams and a thumbhole cuff, cut to sit under a layer without bunching at the elbow.',
    type: 'apparel',
    categoryPath: 'mens-training',
    collections: ['training-essentials'],
    attributes: { material: '92% recycled polyester, 8% elastane', care: 'Machine wash cold', fit: 'Slim' },
    image: img('m-compression-top'),
    colors: [{ name: 'Charcoal', hex: '#3A3A3A', image: img('m-compression-top') }],
    price: '78.00',
    skuPrefix: 'AO-BLAYER',
  },

  /* ---- Women's ---- */
  {
    slug: 'field-oversized-hoodie',
    title: 'Field Oversized Hoodie',
    shortDescription: 'Boxy, long-bodied, brushed inside.',
    description:
      'An oversized hood with a boxy body and a wide ribbed hem. Brushed on the inside, flat on the outside, no print.',
    type: 'apparel',
    categoryPath: 'womens-knitwear',
    collections: ['everyday-layers', 'winter-essentials'],
    attributes: { material: '80% cotton, 20% recycled polyester', care: 'Machine wash cold', fit: 'Oversized' },
    image: img('w-hoodie-oat'),
    colors: [{ name: 'Oat', hex: '#E4DED2', image: img('w-hoodie-oat') }],
    price: '142.00',
    skuPrefix: 'AO-FHOOD',
  },
  {
    slug: 'loop-crew-sweat',
    title: 'Loop Crew Sweat',
    shortDescription: 'A soft crew that holds its shape.',
    description:
      'Loopback cotton with a ribbed neck and a slightly cropped body. Washed before it is cut, so it will not shrink away from the hem.',
    type: 'apparel',
    categoryPath: 'womens-knitwear',
    collections: ['everyday-layers'],
    attributes: { material: '100% cotton loopback', care: 'Machine wash cold', fit: 'Relaxed' },
    image: img('w-crew-grey'),
    colors: [{ name: 'Grey Marl', hex: '#9A9A9A', image: img('w-crew-grey') }],
    price: '96.00',
    skuPrefix: 'AO-LCREW',
  },
  {
    slug: 'hold-high-rise-legging',
    title: 'Hold High-Rise Legging',
    shortDescription: 'High rise, squat-opaque, no front seam.',
    description:
      'A high-rise legging in a dense four-way stretch knit with no front seam and a hidden waistband pocket. Opaque through a full range.',
    type: 'apparel',
    categoryPath: 'womens-training',
    collections: ['training-essentials'],
    attributes: { material: '76% recycled nylon, 24% elastane', care: 'Machine wash cold, line dry', fit: 'Compressive' },
    image: img('w-legging-black'),
    colors: [
      { name: 'Black', hex: '#111111', image: img('w-legging-black') },
      { name: 'Storm', hex: '#6E7B82', image: img('w-legging-olive') },
    ],
    price: '118.00',
    skuPrefix: 'AO-HLEG',
  },
  {
    slug: 'brace-support-bra',
    title: 'Brace Support Bra',
    shortDescription: 'Medium support, wide band, no clasp.',
    description:
      'A pull-on bra with a wide underband and a racer back. Medium support, removable cups, nothing to dig in at the clasp because there is not one.',
    type: 'apparel',
    categoryPath: 'womens-training',
    collections: ['training-essentials'],
    attributes: { material: '78% recycled nylon, 22% elastane', care: 'Machine wash cold, line dry', fit: 'Supportive' },
    image: img('w-bra-support'),
    colors: [{ name: 'Rosewood', hex: '#9E5F63', image: img('w-bra-support') }],
    price: '72.00',
    skuPrefix: 'AO-BBRA',
  },
  {
    slug: 'crop-cotton-tee',
    title: 'Crop Cotton Tee',
    shortDescription: 'Short body, dropped shoulder.',
    description:
      'A cropped tee in mid-weight cotton with a dropped shoulder and a raw-finished hem that softens with washing.',
    type: 'apparel',
    categoryPath: 'womens-training',
    collections: ['everyday-layers'],
    attributes: { material: '100% combed cotton', care: 'Machine wash cold', fit: 'Cropped' },
    image: img('w-tee-cropped'),
    colors: [{ name: 'Black', hex: '#111111', image: img('w-tee-cropped') }],
    price: '46.00',
    skuPrefix: 'AO-CTEE',
  },
  {
    slug: 'trace-running-jacket',
    title: 'Trace Running Jacket',
    shortDescription: 'Wind-resistant, packable, reflective trim.',
    description:
      'A light shell cut for running, with a dropped tail, elastic cuffs and reflective trim at the shoulder seam. Packs into its own pocket.',
    type: 'apparel',
    categoryPath: 'womens-outerwear',
    collections: ['training-essentials'],
    attributes: { material: '100% recycled polyester', care: 'Machine wash cold, line dry', fit: 'Regular' },
    image: img('w-jacket-shell'),
    colors: [{ name: 'Black', hex: '#111111', image: img('w-jacket-shell') }],
    price: '168.00',
    compareAt: '210.00',
    skuPrefix: 'AO-TRJACK',
  },
  {
    slug: 'studio-training-tank',
    title: 'Studio Training Tank',
    shortDescription: 'Fitted, long-bodied, soft hand.',
    description:
      'A fitted tank with a long body that stays tucked, in a brushed knit that sits close without clinging.',
    type: 'apparel',
    categoryPath: 'womens-training',
    collections: ['training-essentials'],
    attributes: { material: '85% recycled nylon, 15% elastane', care: 'Machine wash cold', fit: 'Fitted' },
    image: img('w-tank-studio'),
    colors: [{ name: 'Rosewood', hex: '#9E5F63', image: img('w-tank-studio') }],
    price: '58.00',
    skuPrefix: 'AO-STANK',
  },
  {
    slug: 'off-duty-track-pant',
    title: 'Off-Duty Track Pant',
    shortDescription: 'Straight leg, elastic waist, deep pockets.',
    description:
      'A straight-leg track pant with a covered elastic waist and pockets deep enough to be useful. Cut long so it breaks on the shoe.',
    type: 'apparel',
    categoryPath: 'womens-bottoms',
    collections: ['everyday-layers'],
    attributes: { material: '80% cotton, 20% polyester', care: 'Machine wash cold', fit: 'Straight' },
    image: img('w-pant-studio'),
    colors: [
      { name: 'Black', hex: '#111111', image: img('w-pant-studio') },
      { name: 'Espresso', hex: '#3B2F2B', image: img('m-pant-track') },
    ],
    price: '112.00',
    skuPrefix: 'AO-ODPANT',
  },

  /* ---- Accessories ---- */
  {
    slug: 'everyday-six-panel-cap',
    title: 'Everyday Six-Panel Cap',
    shortDescription: 'Unstructured, washed, no logo.',
    description:
      'An unstructured six-panel in washed cotton twill with a brass slider at the back. No embroidery, no patch.',
    type: 'accessory',
    categoryPath: 'headwear',
    attributes: { material: '100% washed cotton twill', care: 'Spot clean', fit: 'One size' },
    image: img('a-cap-black'),
    colors: [{ name: 'Oat', hex: '#E4DED2', image: img('a-cap-black') }],
    price: '42.00',
    skuPrefix: 'AO-CAP',
    sizes: ['One size'],
  },
  {
    slug: 'ribbed-wool-beanie',
    title: 'Ribbed Wool Beanie',
    shortDescription: 'Deep rib, folds to fit.',
    description:
      'A deep-ribbed beanie in a merino blend that folds to whatever depth you wear it at and springs back after.',
    type: 'accessory',
    categoryPath: 'headwear',
    collections: ['winter-essentials'],
    attributes: { material: '70% merino wool, 30% nylon', care: 'Hand wash cold', fit: 'One size' },
    image: img('a-beanie-ribbed'),
    colors: [{ name: 'Forest', hex: '#2F4237', image: img('a-beanie-ribbed') }],
    price: '48.00',
    skuPrefix: 'AO-BEANIE',
    sizes: ['One size'],
  },
  {
    slug: 'carry-day-pack',
    title: 'Carry Day Pack',
    shortDescription: 'One main compartment, padded sleeve.',
    description:
      'A clean day pack with one main compartment, a padded laptop sleeve and a water-resistant base panel. Nothing printed on the outside.',
    type: 'accessory',
    categoryPath: 'bags',
    attributes: { material: 'Recycled nylon with water-resistant base', care: 'Spot clean', fit: 'One size' },
    image: img('a-backpack'),
    colors: [{ name: 'Black', hex: '#111111', image: img('a-backpack') }],
    price: '145.00',
    skuPrefix: 'AO-PACK',
    sizes: ['One size'],
  },
  {
    slug: 'canvas-carry-tote',
    title: 'Canvas Carry Tote',
    shortDescription: 'Heavy canvas, flat base, long handles.',
    description:
      'A heavy cotton canvas tote with a flat base that lets it stand up, and handles long enough to go over a shoulder in a coat.',
    type: 'accessory',
    categoryPath: 'bags',
    attributes: { material: '16oz cotton canvas', care: 'Machine wash cold', fit: 'One size' },
    image: img('a-tote-canvas'),
    colors: [{ name: 'Natural', hex: '#C8B394', image: img('a-tote-canvas') }],
    price: '58.00',
    skuPrefix: 'AO-TOTE',
    sizes: ['One size'],
  },
  {
    slug: 'ribbed-crew-sock',
    title: 'Ribbed Crew Sock',
    shortDescription: 'Cushioned sole, ribbed leg.',
    description:
      'A ribbed crew sock with a cushioned sole and a reinforced heel and toe. Sold as a single pair.',
    type: 'accessory',
    categoryPath: 'accessories',
    attributes: { material: '78% cotton, 20% polyamide, 2% elastane', care: 'Machine wash cold', fit: 'One size' },
    image: img('a-socks-crew'),
    colors: [{ name: 'Forest', hex: '#2F4237', image: img('a-socks-crew') }],
    price: '18.00',
    skuPrefix: 'AO-SOCK',
    sizes: ['S/M', 'L/XL'],
  },
  {
    slug: 'insulated-steel-bottle',
    title: 'Insulated Steel Bottle',
    shortDescription: '750ml, double-walled, matte finish.',
    description:
      'A 750ml double-walled steel bottle with a matte powder-coat and a leak-tested cap. Holds cold for the length of a session.',
    type: 'accessory',
    categoryPath: 'accessories',
    collections: ['training-essentials'],
    attributes: { material: '18/8 stainless steel', care: 'Hand wash', fit: '750ml' },
    image: img('a-bottle-steel'),
    colors: [{ name: 'Sage', hex: '#6F7F63', image: img('a-bottle-steel') }],
    price: '38.00',
    skuPrefix: 'AO-BOTTLE',
    sizes: ['750ml'],
  },
  {
    slug: 'brushed-gym-towel',
    title: 'Brushed Gym Towel',
    shortDescription: 'Fast-drying, long enough to hang.',
    description:
      'A brushed cotton towel sized for a bench rather than a bathroom, with a hanging loop at one corner.',
    type: 'accessory',
    categoryPath: 'accessories',
    collections: ['training-essentials'],
    attributes: { material: '100% brushed cotton', care: 'Machine wash warm', fit: '100 × 50cm' },
    image: img('a-towel-gym'),
    colors: [{ name: 'Grey', hex: '#9A9A9A', image: img('a-towel-gym') }],
    price: '32.00',
    skuPrefix: 'AO-TOWEL',
    sizes: ['One size'],
  },
  {
    slug: 'lambswool-scarf',
    title: 'Lambswool Scarf',
    shortDescription: 'Brushed lambswool, fringed ends.',
    description:
      'A brushed lambswool scarf, wide enough to double and long enough to knot, with hand-finished fringing.',
    type: 'accessory',
    categoryPath: 'accessories',
    collections: ['winter-essentials'],
    attributes: { material: '100% lambswool', care: 'Dry clean', fit: '180 × 30cm' },
    image: img('a-scarf-wool'),
    colors: [{ name: 'Multi', hex: '#8E5A6B', image: img('a-scarf-wool') }],
    price: '88.00',
    skuPrefix: 'AO-SCARF',
    sizes: ['One size'],
  },
];

/* ------------------------------------------------------------------ *
 *  Run
 * ------------------------------------------------------------------ */

function dbHost(): string {
  const url = process.env.DATABASE_URL ?? '';
  const match = url.match(/@([^/:]+)/);
  return match?.[1] ?? 'unknown host';
}

async function main() {
  const host = dbHost();

  console.log(`\n  Target database: ${host}`);
  console.log('  This inserts FABRICATED products with stock photography.');
  console.log('  It never deletes and skips slugs that already exist.\n');

  if (!DRY && !CONFIRMED) {
    console.error(
      '  Refusing to write without --confirm.\n' +
        `  Run:  npm run demo:products -- --dry-run      (see what it would add)\n` +
        `        npm run demo:products -- --confirm      (write to ${host})\n`
    );
    process.exitCode = 1;
    return;
  }

  const db = getDb();

  const existing = new Set(
    (
      await db
        .select({ slug: products.slug })
        .from(products)
        .where(inArray(products.slug, DEMO.map((p) => p.slug)))
    ).map((r) => r.slug)
  );

  const todo = DEMO.filter((p) => !existing.has(p.slug));
  console.log(`  ${existing.size} already present, ${todo.length} to add.`);

  if (DRY) {
    for (const p of todo) {
      console.log(`    + ${p.slug}  ${matrix(p).length} variants  $${p.price}`);
    }
    return;
  }
  if (todo.length === 0) return;

  const toPublish: string[] = [];

  await withTransaction(async (tx) => {
    /* ---- brand ---- */
    const [brand] = await tx.select().from(brands).limit(1);
    if (!brand) throw new Error('No brand row. Run the catalogue seed first.');

    /* ---- categories, additively ---- */
    const catRows = await tx.select({ id: categories.id, slug: categories.slug }).from(categories);
    const catIds = new Map(catRows.map((c) => [c.slug, c.id]));

    for (const c of NEW_CATEGORIES) {
      if (catIds.has(c.slug)) continue;
      const parentId = c.parent ? catIds.get(c.parent) : null;
      if (c.parent && !parentId) {
        console.log(`    ! skipping category ${c.slug}: parent ${c.parent} not found`);
        continue;
      }
      const parentRow = parentId
        ? (await tx.select().from(categories).where(eq(categories.id, parentId)).limit(1))[0]
        : null;
      const [row] = await tx
        .insert(categories)
        .values({
          slug: c.slug,
          name: c.name,
          parentId: parentId ?? null,
          path: parentRow ? `${parentRow.path}/${c.slug}` : `/${c.slug}`,
          depth: parentRow ? parentRow.depth + 1 : 0,
          position: c.position,
          isActive: true,
        })
        .returning();
      catIds.set(c.slug, row.id);
      console.log(`    + category ${c.slug}`);
    }

    /* ---- collections, additively ---- */
    const colRows = await tx.select({ id: collections.id, slug: collections.slug }).from(collections);
    const colIds = new Map(colRows.map((c) => [c.slug, c.id]));

    for (const c of NEW_COLLECTIONS) {
      if (colIds.has(c.slug)) continue;
      const [row] = await tx
        .insert(collections)
        .values({
          slug: c.slug,
          title: c.title,
          description: c.description,
          isActive: true,
          position: colIds.size,
          publishedAt: new Date(),
        })
        .returning();
      colIds.set(c.slug, row.id);
      console.log(`    + collection ${c.slug}`);
    }

    /* ---- attributes, additively ---- */
    const attrRows = await tx.select({ id: productAttributes.id, key: productAttributes.key }).from(productAttributes);
    const attrIds = new Map(attrRows.map((a) => [a.key, a.id]));

    /* ---- products ---- */
    for (const p of todo) {
      const categoryId = catIds.get(p.categoryPath);
      if (!categoryId) {
        console.log(`    ! skipping ${p.slug}: category ${p.categoryPath} missing`);
        continue;
      }

      const [product] = await tx
        .insert(products)
        .values({
          brandId: brand.id,
          slug: p.slug,
          title: p.title,
          shortDescription: p.shortDescription,
          description: p.description,
          productType: p.type,
          currency: CURRENCY,
          status: 'draft',
          seoDescription: p.shortDescription,
        })
        .returning();

      const variants = matrix(p);
      await tx.insert(productVariants).values(
        variants.map((v, i) => ({
          productId: product.id,
          sku: v.sku,
          title: `${v.color} / ${v.size}`,
          price: fromNumericString(v.price),
          compareAtPrice: v.compareAt ? fromNumericString(v.compareAt) : null,
          currency: CURRENCY,
          options: { color: v.color, colorHex: v.colorHex, size: v.size },
          position: i,
        }))
      );

      await tx
        .insert(productCategories)
        .values({ productId: product.id, categoryId, isPrimary: true });

      for (const slug of p.collections ?? []) {
        const collectionId = colIds.get(slug);
        if (collectionId) {
          await tx.insert(collectionProducts).values({ collectionId, productId: product.id, position: 0 });
        }
      }

      for (const [key, value] of Object.entries(p.attributes ?? {})) {
        const attributeId = attrIds.get(key);
        if (attributeId) {
          await tx.insert(productAttributeValues).values({ productId: product.id, attributeId, value });
        }
      }

      /* ---- images: one primary, then one per colour ---- */
      await tx.insert(productImages).values({
        productId: product.id,
        url: p.image,
        alt: `${p.title} — product photograph`,
        role: 'gallery',
        isPrimary: true,
        position: 0,
      });

      const variantRows = await tx
        .select({ id: productVariants.id, options: productVariants.options })
        .from(productVariants)
        .where(eq(productVariants.productId, product.id));

      const seen = new Set<string>();
      let position = 1;
      for (const variant of variantRows) {
        const color = variant.options.color;
        if (!color || seen.has(color)) continue;
        seen.add(color);
        const url = p.colors.find((c) => c.name === color)?.image;
        if (!url) continue;
        await tx.insert(productImages).values({
          productId: product.id,
          variantId: variant.id,
          url,
          alt: `${p.title} in ${color}`,
          role: 'swatch',
          isPrimary: false,
          position: position++,
        });
      }

      await recomputeProductPricing(product.id, tx);
      toPublish.push(product.id);
      console.log(`    + ${p.slug}  (${variants.length} variants)`);
    }
  });

  // Published through the same service the admin uses, outside the
  // transaction, so each product goes live exactly the way a human would
  // publish it — validation, audit entry and all.
  for (const id of toPublish) {
    const [row] = await db
      .select({ version: products.version })
      .from(products)
      .where(eq(products.id, id))
      .limit(1);
    await publishProduct(id, row.version, null);
  }

  const [{ total }] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(products)
    .where(and(eq(products.status, 'active')));

  console.log(`\n  Added ${toPublish.length}. Catalogue now has ${total} published products.`);
  console.log('  FABRICATED DEMO DATA — replace before trading.\n');
}

main()
  .then(() => closeDb())
  .then(() => process.exit(0))
  .catch(async (error) => {
    console.error('[demo] failed:', error);
    await closeDb().catch(() => {});
    process.exit(1);
  });
