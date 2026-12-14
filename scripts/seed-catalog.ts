/**
 * Development catalogue seed.
 *
 * THIS IS NOT PRODUCTION DATA. Every product, price and description below is
 * fabricated to exercise the catalogue: variant option handling, price-range
 * denormalisation, sale flags, the category tree, collections, facets and
 * search ranking. None of it describes a real garment Atlas & Oak sells.
 *
 * It refuses to run outside development for exactly that reason — a seed that
 * can reach production is how invented products end up on a live storefront.
 *
 * Usage: npm run db:seed:catalog
 */
import '@/core/config/load-env';
import { env } from '@/core/config/env';
import { getDb, closeDb } from '@/core/db/client';
import { withTransaction } from '@/core/db/transaction';
import { fromNumericString } from '@/core/money';
import { eq, sql } from 'drizzle-orm';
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
import { ensureDefaultVariant, publishProduct } from '@/modules/catalog/product-service';

if (env.APP_ENV !== 'local' && env.APP_ENV !== 'test') {
  throw new Error(
    `Refusing to seed fabricated catalogue data into APP_ENV=${env.APP_ENV}. ` +
      'This seed is for local development only.'
  );
}

/**
 * Development seed currency — USD, pending a business decision.
 *
 * The launch currency is INR and every `currency` column already defaults to
 * 'INR'. These seed prices are fabricated USD figures, so flipping the code
 * alone would relabel a 148.00 hoodie as Rs 148 — wrong by two orders of
 * magnitude. Converting at an exchange rate would invent prices just as
 * surely.
 *
 * The correct fix needs real INR price points from the business. Until those
 * arrive this stays USD and stays honest; see the INR migration proposal in
 * the Phase 3.5 report and docs/ARCHITECTURE.md Section 24.
 */
const CURRENCY = 'USD';

type SeedVariant = {
  sku: string;
  price: string;
  compareAt?: string;
  image?: string;
  /**
   * Purchasable option dimensions. Open-ended on purpose: the storefront
   * discovers dimensions from the data, so a new one needs no code change
   * here or there.
   */
  color?: string;
  colorHex?: string;
  size?: string;
  strap?: string;
  length?: string;
};

type SeedProduct = {
  slug: string;
  title: string;
  shortDescription: string;
  description: string;
  type: 'apparel' | 'footwear' | 'accessory';
  categoryPath: string;
  collections?: string[];
  attributes?: Record<string, string>;
  image: string;
  variants: SeedVariant[];
  /** Set for products with nothing to choose; creates one default variant. */
  defaultVariantPrice?: string;
  publish?: boolean;
};

const APPAREL_SIZES = ['XS', 'S', 'M', 'L', 'XL'];
const SHOE_SIZES = ['UK 6', 'UK 7', 'UK 8', 'UK 9', 'UK 10'];

/** Builds a colour x size variant matrix, the normal shape for apparel. */
function matrix(
  prefix: string,
  colors: { name: string; hex: string; image: string }[],
  sizes: string[],
  price: string,
  compareAt?: string
): SeedVariant[] {
  const out: SeedVariant[] = [];
  for (const color of colors) {
    for (const size of sizes) {
      out.push({
        sku: `${prefix}-${color.name.replace(/\s+/g, '').toUpperCase().slice(0, 4)}-${size.replace(/\s+/g, '')}`,
        price,
        compareAt,
        color: color.name,
        colorHex: color.hex,
        size,
        image: color.image,
      });
    }
  }
  return out;
}

const CATEGORY_TREE: { slug: string; name: string; parent?: string; position: number }[] = [
  { slug: 'men', name: 'Men', position: 0 },
  { slug: 'women', name: 'Women', position: 1 },
  { slug: 'accessories', name: 'Accessories', position: 2 },
  { slug: 'mens-knitwear', name: 'Knitwear', parent: 'men', position: 0 },
  { slug: 'mens-shirts', name: 'Shirts', parent: 'men', position: 1 },
  { slug: 'mens-outerwear', name: 'Outerwear', parent: 'men', position: 2 },
  { slug: 'mens-footwear', name: 'Footwear', parent: 'men', position: 3 },
  { slug: 'womens-dresses', name: 'Dresses', parent: 'women', position: 0 },
  { slug: 'womens-knitwear', name: 'Knitwear', parent: 'women', position: 1 },
  { slug: 'watches', name: 'Watches', parent: 'accessories', position: 0 },
];

const COLLECTIONS = [
  { slug: 'winter-essentials', title: 'Winter Essentials', description: 'Layers for the cold months.' },
  { slug: 'the-linen-edit', title: 'The Linen Edit', description: 'Breathable weaves, considered cuts.' },
];

const ATTRIBUTES = [
  { key: 'material', label: 'Material', scope: 'descriptive' as const, filterable: true, position: 0 },
  { key: 'care', label: 'Care', scope: 'descriptive' as const, filterable: false, position: 1 },
  { key: 'fit', label: 'Fit', scope: 'descriptive' as const, filterable: true, position: 2 },
  { key: 'color', label: 'Colour', scope: 'variant_option' as const, filterable: true, position: 3 },
  { key: 'size', label: 'Size', scope: 'variant_option' as const, filterable: true, position: 4 },
];

const HOODIE_COLORS = [
  { name: 'Sand', hex: '#e4d3b8', image: '/products/hoodie-sand.png' },
  { name: 'Charcoal', hex: '#2b2d33', image: '/products/hoodie-charcoal.png' },
  { name: 'Sage', hex: '#6d7a63', image: '/products/hoodie-sage.png' },
];
const SHIRT_COLORS = [
  { name: 'Optic White', hex: '#f1efe9', image: '/products/shirt-white.png' },
  { name: 'Cobalt', hex: '#3a56c4', image: '/products/shirt-cobalt.png' },
  { name: 'Sand', hex: '#d9c7a6', image: '/products/shirt-sand.png' },
];
const JACKET_COLORS = [
  { name: 'Ink', hex: '#15161a', image: '/products/jacket-ink.png' },
  { name: 'Olive', hex: '#4e5438', image: '/products/jacket-olive.png' },
];
const DRESS_COLORS = [
  { name: 'Noir', hex: '#16151a', image: '/products/dress-noir.png' },
  { name: 'Orchid', hex: '#9b6fae', image: '/products/dress-orchid.png' },
  { name: 'Crimson', hex: '#8f2235', image: '/products/dress-crimson.png' },
];
const SNEAKER_COLORS = [
  { name: 'Chalk', hex: '#f0ece4', image: '/products/sneaker-chalk.png' },
  { name: 'Onyx', hex: '#1f2128', image: '/products/sneaker-onyx.png' },
];

const SEED: SeedProduct[] = [
  {
    slug: 'atlas-heavyweight-hoodie',
    title: 'Atlas Heavyweight Hoodie',
    shortDescription: 'Brushed loopback cotton with a relaxed shoulder.',
    description:
      'A heavyweight hoodie in 480gsm brushed loopback cotton, garment-dyed for depth of colour. Cut with a relaxed shoulder and a slightly cropped body so it layers without bulk. Ribbed cuffs and hem hold their shape through repeated washing.',
    type: 'apparel',
    categoryPath: 'mens-knitwear',
    collections: ['winter-essentials'],
    attributes: { material: '100% organic cotton', care: 'Machine wash cold, line dry', fit: 'Relaxed' },
    image: '/products/hoodie-sand.png',
    variants: matrix('AO-HOOD', HOODIE_COLORS, APPAREL_SIZES, '148.00'),
    publish: true,
  },
  {
    slug: 'oak-linen-shirt',
    title: 'Oak Linen Shirt',
    shortDescription: 'Washed European linen, cut long and easy.',
    description:
      'Woven from washed European linen that softens with every wear. A longer body and dropped shoulder keep the drape relaxed, while a single patch pocket and mother-of-pearl buttons keep the detailing quiet.',
    type: 'apparel',
    categoryPath: 'mens-shirts',
    collections: ['the-linen-edit'],
    attributes: { material: '100% French linen', care: 'Machine wash cold, warm iron', fit: 'Relaxed' },
    image: '/products/shirt-white.png',
    variants: matrix('AO-LSHIRT', SHIRT_COLORS, APPAREL_SIZES, '118.00', '158.00'),
    publish: true,
  },
  {
    slug: 'meridian-field-jacket',
    title: 'Meridian Field Jacket',
    shortDescription: 'Waxed cotton with a storm-proof collar.',
    description:
      'A field jacket in 8oz waxed cotton with a four-pocket front and a storm collar that fastens flat. Lined in brushed cotton twill, with articulated elbows that keep the sleeve clean through movement.',
    type: 'apparel',
    categoryPath: 'mens-outerwear',
    collections: ['winter-essentials'],
    attributes: { material: 'Waxed cotton, cotton twill lining', care: 'Spot clean, re-wax annually', fit: 'Regular' },
    image: '/products/jacket-ink.png',
    variants: matrix('AO-FIELD', JACKET_COLORS, APPAREL_SIZES, '395.00'),
    publish: true,
  },
  {
    slug: 'solstice-slip-dress',
    title: 'Solstice Slip Dress',
    shortDescription: 'Bias-cut satin with an adjustable strap.',
    description:
      'Cut on the bias so it falls without clinging, in a matte satin that catches light rather than reflecting it. Adjustable straps and a concealed side zip; fully lined through the body.',
    type: 'apparel',
    categoryPath: 'womens-dresses',
    attributes: { material: 'Matte satin, 100% viscose', care: 'Dry clean only', fit: 'Slim' },
    image: '/products/dress-noir.png',
    variants: matrix('AO-SLIP', DRESS_COLORS, APPAREL_SIZES, '245.00', '310.00'),
    publish: true,
  },
  {
    slug: 'cirrus-knit-sneaker',
    title: 'Cirrus Knit Sneaker',
    shortDescription: 'Seamless knit upper on a cupsole.',
    description:
      'A seamless engineered-knit upper over a vulcanised cupsole, with a moulded footbed that holds its shape. Built to be worn without socks and to stay quiet underfoot.',
    type: 'footwear',
    categoryPath: 'mens-footwear',
    attributes: { material: 'Recycled knit upper, rubber cupsole', care: 'Wipe clean', fit: 'True to size' },
    image: '/products/sneaker-chalk.png',
    variants: matrix('AO-CIRRUS', SNEAKER_COLORS, SHOE_SIZES, '185.00'),
    publish: true,
  },
  {
    slug: 'harbour-automatic-watch',
    title: 'Harbour Automatic Watch',
    shortDescription: '38mm case, sapphire crystal, 42-hour reserve.',
    description:
      'A 38mm automatic in brushed stainless steel with a domed sapphire crystal and an exhibition case back. Forty-two hours of power reserve, water resistant to 50 metres, on an interchangeable strap.',
    type: 'accessory',
    categoryPath: 'watches',
    attributes: { material: 'Stainless steel, sapphire crystal', care: 'Service every five years', fit: '38mm case' },
    image: '/products/watch-steel.png',
    // Strap, not colour: the dimension a watch buyer actually chooses, and
    // the case that proves the storefront is not hardcoded to size/colour.
    variants: [
      { sku: 'AO-HARB-LEATHER', price: '620.00', strap: 'Leather', image: '/products/watch-steel.png' },
      { sku: 'AO-HARB-STEEL', price: '680.00', strap: 'Steel link', image: '/products/watch-gunmetal.png' },
      { sku: 'AO-HARB-GOLD', price: '745.00', strap: 'Brushed gold', image: '/products/watch-gold.png' },
    ],
    publish: true,
  },
  {
    slug: 'meridian-chain-necklace',
    title: 'Meridian Chain Necklace',
    shortDescription: 'Recycled sterling silver, three lengths.',
    description:
      'A fine cable chain in recycled sterling silver with a hand-finished clasp. Offered in three lengths so it layers cleanly with other pieces.',
    type: 'accessory',
    categoryPath: 'watches',
    attributes: { material: 'Recycled sterling silver', care: 'Polish with a soft cloth', fit: 'Fine gauge' },
    image: '/products/torus.png',
    // Length-only: a single non-colour, non-size dimension.
    variants: [
      { sku: 'AO-MERID-40', price: '140.00', length: '40cm' },
      { sku: 'AO-MERID-45', price: '150.00', length: '45cm' },
      { sku: 'AO-MERID-50', price: '160.00', length: '50cm' },
    ],
    publish: true,
  },
  {
    slug: 'drift-cashmere-scarf',
    title: 'Drift Cashmere Scarf',
    shortDescription: 'One size, woven in Scotland.',
    description:
      'A generously sized scarf in two-ply cashmere, woven in Scotland and finished with hand-knotted fringing. One size.',
    type: 'accessory',
    categoryPath: 'watches',
    attributes: { material: '100% cashmere', care: 'Dry clean only', fit: 'One size' },
    image: '/products/fabric-blue.png',
    // Nothing to choose: exercises the implicit default variant path. The
    // seed leaves `variants` empty and calls ensureDefaultVariant below.
    variants: [],
    defaultVariantPrice: '220.00',
    publish: true,
  },
  {
    slug: 'vale-merino-crew',
    title: 'Vale Merino Crew',
    shortDescription: 'Fine-gauge merino, fully fashioned.',
    description:
      'Fully fashioned in fine-gauge extra-fine merino, so the seams follow the body rather than cutting across it. Light enough to layer under a jacket, warm enough to wear alone.',
    type: 'apparel',
    categoryPath: 'womens-knitwear',
    collections: ['winter-essentials'],
    attributes: { material: '100% extra-fine merino wool', care: 'Hand wash cold, dry flat', fit: 'Slim' },
    image: '/products/hoodie-ivory.png',
    variants: matrix(
      'AO-VALE',
      [
        { name: 'Ivory', hex: '#efe6d6', image: '/products/hoodie-ivory.png' },
        { name: 'Navy', hex: '#3b4a6b', image: '/products/hoodie-navy.png' },
      ],
      APPAREL_SIZES,
      '165.00'
    ),
    publish: true,
  },
  {
    slug: 'draft-spring-overshirt',
    title: 'Draft Spring Overshirt',
    shortDescription: 'Unpublished draft used to verify visibility scoping.',
    description:
      'A deliberately unpublished product. Its presence in the database and absence from every storefront listing is what the visibility tests assert.',
    type: 'apparel',
    categoryPath: 'mens-shirts',
    attributes: { material: 'Cotton twill', care: 'Machine wash cold', fit: 'Regular' },
    image: '/products/shirt-sand.png',
    variants: matrix('AO-DRAFT', [SHIRT_COLORS[2]], APPAREL_SIZES, '135.00'),
    publish: false,
  },
];

async function main() {
  const db = getDb();

  console.log('[seed] clearing catalogue tables');
  await db.execute(sql`
    truncate table
      collection_products, collections,
      product_attribute_values, product_attributes,
      product_images, product_categories, product_variants, products,
      categories, brands
    restart identity cascade
  `);

  const needsDefaultVariant: { id: string; price: string; publish: boolean }[] = [];

  await withTransaction(async (tx) => {
    const [brand] = await tx
      .insert(brands)
      .values({
        slug: 'atlas-and-oak',
        name: 'Atlas & Oak',
        description: 'Considered essentials, made to outlast the season.',
      })
      .returning();

    /* ---- categories ---- */
    const categoryIds = new Map<string, string>();
    const categoryPaths = new Map<string, string>();

    for (const node of CATEGORY_TREE) {
      const parentPath = node.parent ? categoryPaths.get(node.parent)! : '';
      const parentDepth = node.parent ? parentPath.split('/').length - 2 : -1;
      const [row] = await tx
        .insert(categories)
        .values({
          parentId: node.parent ? categoryIds.get(node.parent)! : null,
          slug: node.slug,
          name: node.name,
          path: `${parentPath}/${node.slug}`,
          depth: parentDepth + 1,
          position: node.position,
          isActive: true,
        })
        .returning();
      categoryIds.set(node.slug, row.id);
      categoryPaths.set(node.slug, row.path);
    }

    /* ---- attributes ---- */
    const attributeIds = new Map<string, string>();
    for (const a of ATTRIBUTES) {
      const [row] = await tx
        .insert(productAttributes)
        .values({
          key: a.key,
          label: a.label,
          scope: a.scope,
          isFilterable: a.filterable,
          position: a.position,
        })
        .returning();
      attributeIds.set(a.key, row.id);
    }

    /* ---- collections ---- */
    const collectionIds = new Map<string, string>();
    for (const [i, c] of COLLECTIONS.entries()) {
      const [row] = await tx
        .insert(collections)
        .values({
          slug: c.slug,
          title: c.title,
          description: c.description,
          isActive: true,
          position: i,
          publishedAt: new Date(),
        })
        .returning();
      collectionIds.set(c.slug, row.id);
    }

    /* ---- products ---- */
    for (const p of SEED) {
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

      // A product with nothing to choose has no variants here; its single
      // default variant is created after the transaction.
      if (p.variants.length > 0) {
        await tx.insert(productVariants).values(
          p.variants.map((v, i) => ({
            productId: product.id,
            sku: v.sku,
            title: [v.color, v.size, v.strap, v.length].filter(Boolean).join(' / ') || null,
            price: fromNumericString(v.price),
            compareAtPrice: v.compareAt ? fromNumericString(v.compareAt) : null,
            currency: CURRENCY,
            options: Object.fromEntries(
              Object.entries({
                color: v.color,
                colorHex: v.colorHex,
                size: v.size,
                strap: v.strap,
                length: v.length,
              }).filter(([, value]) => value !== undefined)
            ) as Record<string, string>,
            position: i,
          }))
        );
      }

      await tx
        .insert(productCategories)
        .values({ productId: product.id, categoryId: categoryIds.get(p.categoryPath)!, isPrimary: true });

      for (const slug of p.collections ?? []) {
        await tx
          .insert(collectionProducts)
          .values({ collectionId: collectionIds.get(slug)!, productId: product.id, position: 0 });
      }

      for (const [key, value] of Object.entries(p.attributes ?? {})) {
        await tx
          .insert(productAttributeValues)
          .values({ productId: product.id, attributeId: attributeIds.get(key)!, value });
      }

      /* ---- images: one primary, plus a swatch per colour variant ---- */
      await tx.insert(productImages).values({
        productId: product.id,
        url: p.image,
        alt: `${p.title} — product photograph`,
        role: 'gallery',
        isPrimary: true,
        position: 0,
      });

      const seenColors = new Set<string>();
      const variantRows = await tx
        .select({ id: productVariants.id, options: productVariants.options })
        .from(productVariants)
        .where(eq(productVariants.productId, product.id));

      let position = 1;
      for (const variant of variantRows) {
        const color = variant.options.color;
        if (!color || seenColors.has(color)) continue;
        seenColors.add(color);
        const image = p.variants.find((v) => v.color === color)?.image;
        if (!image) continue;
        await tx.insert(productImages).values({
          productId: product.id,
          variantId: variant.id,
          url: image,
          alt: `${p.title} in ${color}`,
          role: 'swatch',
          isPrimary: false,
          position: position++,
        });
      }

      await recomputeProductPricing(product.id, tx);

      // A product with nothing to choose is finished after the transaction,
      // through the same service the admin API uses: create the draft, give
      // it its default variant, then publish. Exactly the real flow.
      if (p.defaultVariantPrice) {
        needsDefaultVariant.push({ id: product.id, price: p.defaultVariantPrice, publish: !!p.publish });
      }

      if (p.publish && !p.defaultVariantPrice) {
        await tx
          .update(products)
          .set({ status: 'active', publishedAt: new Date() })
          .where(eq(products.id, product.id));
      }
    }
  });

  for (const pending of needsDefaultVariant) {
    const { created } = await ensureDefaultVariant(pending.id, { price: pending.price }, null);
    if (!created) console.log(`[seed] default variant already present for ${pending.id}`);
    if (pending.publish) {
      const [row] = await db
        .select({ version: products.version })
        .from(products)
        .where(eq(products.id, pending.id))
        .limit(1);
      await publishProduct(pending.id, row.version, null);
    }
  }

  const [{ count }] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(products);

  console.log(`[seed] ${count} products (${SEED.filter((p) => p.publish).length} published)`);
  console.log('[seed] FABRICATED DEVELOPMENT DATA — not for production use');
}

main()
  .then(() => closeDb())
  .then(() => process.exit(0))
  .catch(async (e) => {
    console.error('[seed] failed:', e);
    await closeDb().catch(() => {});
    process.exit(1);
  });
