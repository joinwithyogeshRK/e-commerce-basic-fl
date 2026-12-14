import { relations, sql } from 'drizzle-orm';
import {
  boolean,
  check,
  customType,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { createdAt, deletedAt, money, primaryId, timestamps } from '@/core/db/types';

/**
 * Product catalogue — single brand.
 *
 * Atlas & Oak owns and sells every product. The previous revision of this
 * schema carried `seller_id NOT NULL` on products and variants, inherited from
 * a marketplace model that has since been ruled out. That column made it
 * impossible to create a product without inventing a seller, so it is gone
 * along with the `sellers` tables. See docs/ARCHITECTURE.md §16.
 */

/**
 * Product lifecycle: draft -> active -> archived.
 *
 * `pending_review` is retained from the previous revision but is unused and
 * unreachable: nothing in the service layer can set it. Removing an enum
 * value in Postgres requires recreating the type and rewriting every
 * dependent column, which takes an ACCESS EXCLUSIVE lock on `products` — real
 * downtime on a large catalogue, for no functional gain. The transition rules
 * in `product-service.ts` are the authority on which states are reachable.
 */
export const productStatusEnum = pgEnum('product_status', [
  'draft',
  'pending_review',
  'active',
  'archived',
]);

export const productTypeEnum = pgEnum('product_type', [
  'apparel',
  'footwear',
  'accessory',
  'other',
]);

/** Postgres full-text vector, maintained by the database. */
const tsvector = customType<{ data: string }>({ dataType: () => 'tsvector' });

/* ------------------------------------------------------------------ *
 *  Brand identity
 * ------------------------------------------------------------------ */

/**
 * Store brand identity — exactly one row, "Atlas & Oak".
 *
 * Kept as a table rather than a constant so brand name, logo and copy can be
 * edited without a deployment, and so SEO/structured data has a single source.
 * Deliberately NOT a multi-brand catalogue: there is no brand management UI
 * and no public brand browsing, because a single-brand store does not need
 * either and `/brand/<slug>` pages would be duplicate content.
 */
export const brands = pgTable(
  'brands',
  {
    id: primaryId(),
    slug: varchar('slug', { length: 140 }).notNull(),
    name: varchar('name', { length: 200 }).notNull(),
    description: text('description'),
    logoUrl: text('logo_url'),
    isActive: boolean('is_active').notNull().default(true),
    ...timestamps,
    deletedAt: deletedAt(),
  },
  (t) => [uniqueIndex('brands_slug_uq').on(t.slug)]
);

/* ------------------------------------------------------------------ *
 *  Categories
 * ------------------------------------------------------------------ */

/**
 * Self-referencing category tree.
 *
 * `path` holds the materialised ancestor chain (`/men/clothing/shirts`) so a
 * storefront can fetch an entire subtree with one indexed prefix scan instead
 * of a recursive CTE on every category page. `depth` is derived from it.
 *
 * Cycles are prevented in the service layer, which walks the ancestor chain
 * before accepting a parent — a self-reference or a loop would make `path`
 * unmaintainable and could hang a recursive read.
 */
export const categories = pgTable(
  'categories',
  {
    id: primaryId(),
    parentId: uuid('parent_id'),
    slug: varchar('slug', { length: 140 }).notNull(),
    name: varchar('name', { length: 200 }).notNull(),
    description: text('description'),
    imageUrl: text('image_url'),
    path: text('path').notNull(),
    depth: integer('depth').notNull().default(0),
    position: integer('position').notNull().default(0),
    isActive: boolean('is_active').notNull().default(true),
    seoTitle: varchar('seo_title', { length: 200 }),
    seoDescription: varchar('seo_description', { length: 320 }),
    ...timestamps,
    deletedAt: deletedAt(),
  },
  (t) => [
    uniqueIndex('categories_slug_uq').on(t.slug),
    index('categories_parent_idx').on(t.parentId),
    index('categories_path_idx').on(t.path),
    index('categories_active_idx').on(t.isActive, t.position),
    check('categories_depth_bounded', sql`${t.depth} >= 0 AND ${t.depth} <= 5`),
    check('categories_not_own_parent', sql`${t.parentId} IS NULL OR ${t.parentId} <> ${t.id}`),
  ]
);

/* ------------------------------------------------------------------ *
 *  Products
 * ------------------------------------------------------------------ */

/**
 * A product is the merchandising unit shown on a PDP.
 *
 * It never carries a sellable price or stock — those belong to variants,
 * because a size/colour is what a customer actually buys. `minPrice`/`maxPrice`
 * are denormalised from active variants purely so list queries can sort and
 * filter by price without a join; they are recomputed on every variant write.
 */
export const products = pgTable(
  'products',
  {
    id: primaryId(),
    brandId: uuid('brand_id').references(() => brands.id, { onDelete: 'set null' }),
    slug: varchar('slug', { length: 180 }).notNull(),
    /** Display name. */
    title: varchar('title', { length: 300 }).notNull(),
    /** One-line summary for cards and meta descriptions. */
    shortDescription: varchar('short_description', { length: 400 }),
    description: text('description'),
    status: productStatusEnum('status').notNull().default('draft'),
    productType: productTypeEnum('product_type').notNull().default('apparel'),

    /** Denormalised from active variants; recomputed on variant write. */
    minPrice: money('min_price'),
    maxPrice: money('max_price'),
    /** True when any active variant has a compare-at above its price. */
    onSale: boolean('on_sale').notNull().default(false),
    currency: varchar('currency', { length: 3 }).notNull().default('INR'),

    seoTitle: varchar('seo_title', { length: 200 }),
    seoDescription: varchar('seo_description', { length: 320 }),

    ratingAverageBps: integer('rating_average_bps').notNull().default(0),
    ratingCount: integer('rating_count').notNull().default(0),

    /** Optimistic concurrency guard for simultaneous admin edits. */
    version: integer('version').notNull().default(1),
    publishedAt: timestamp('published_at', { withTimezone: true, mode: 'date' }),
    archivedAt: timestamp('archived_at', { withTimezone: true, mode: 'date' }),

    /**
     * Full-text search vector, maintained by Postgres.
     *
     * A stored generated column rather than a trigger: it cannot drift from
     * its inputs, needs no maintenance code, and the GIN index on it turns a
     * catalogue search into an index scan instead of a sequential ILIKE.
     * Weighting puts the name above the summary above the body.
     *
     * The config is `english`, not `simple`, so the stemmer folds plurals:
     * a shopper searching "shirts" finds "Linen Shirt". With `simple` that
     * query returns nothing, which is the single most common way catalogue
     * search disappoints. Every query site must name the SAME config — a
     * vector built with one and queried with another silently matches
     * nothing.
     */
    searchVector: tsvector('search_vector').generatedAlwaysAs(
      sql`setweight(to_tsvector('english', coalesce(title, '')), 'A') ||
          setweight(to_tsvector('english', coalesce(short_description, '')), 'B') ||
          setweight(to_tsvector('english', coalesce(description, '')), 'C')`
    ),

    ...timestamps,
    deletedAt: deletedAt(),
  },
  (t) => [
    uniqueIndex('products_slug_uq').on(t.slug),
    index('products_brand_idx').on(t.brandId),
    index('products_status_idx').on(t.status),
    // Storefront list: live products, newest first.
    index('products_live_created_idx')
      .on(t.status, t.createdAt, t.id)
      .where(sql`${t.deletedAt} IS NULL`),
    index('products_price_idx').on(t.minPrice).where(sql`${t.status} = 'active'`),
    index('products_sale_idx').on(t.onSale).where(sql`${t.onSale} = true`),
    index('products_search_idx').using('gin', t.searchVector),
    // Trigram index backing the typo-tolerant fallback. Full-text search
    // matches whole lexemes, so "linnen" finds nothing; similarity on the
    // title catches the misspelling. Requires the pg_trgm extension, created
    // in migration 0005.
    index('products_title_trgm_idx').using('gin', sql`${t.title} gin_trgm_ops`),
    check('products_price_non_negative', sql`${t.minPrice} IS NULL OR ${t.minPrice} >= 0`),
    check(
      'products_price_range_ordered',
      sql`${t.minPrice} IS NULL OR ${t.maxPrice} IS NULL OR ${t.maxPrice} >= ${t.minPrice}`
    ),
    // A product cannot be published without the fields a PDP needs.
    check(
      'products_publishable_fields',
      sql`${t.status} <> 'active' OR (${t.publishedAt} IS NOT NULL AND ${t.description} IS NOT NULL AND ${t.minPrice} IS NOT NULL)`
    ),
    check('products_archived_consistency', sql`${t.status} <> 'archived' OR ${t.archivedAt} IS NOT NULL`),
  ]
);

/**
 * The purchasable unit.
 *
 * `options` holds the variant-defining selections, e.g. `{ size: "M",
 * colour: "Ink" }`. These are deliberately distinct from `product_attribute_values`,
 * which are descriptive specifications (material, fit, pattern) that a
 * customer reads but does not choose between.
 *
 * Stock lives nowhere in this table. Phase 4 attaches `inventory` rows keyed
 * on `variant_id`, so adding it requires no change here.
 */
export const productVariants = pgTable(
  'product_variants',
  {
    id: primaryId(),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    /** Globally unique — single brand, one SKU namespace. */
    sku: varchar('sku', { length: 80 }).notNull(),
    title: varchar('title', { length: 200 }),
    price: money('price').notNull(),
    /** Reference "was" price. Only meaningful when above `price`. */
    compareAtPrice: money('compare_at_price'),
    currency: varchar('currency', { length: 3 }).notNull().default('INR'),
    options: jsonb('options').$type<Record<string, string>>().notNull().default({}),
    weightGrams: integer('weight_grams'),
    isActive: boolean('is_active').notNull().default(true),
    position: integer('position').notNull().default(0),
    version: integer('version').notNull().default(1),
    ...timestamps,
    deletedAt: deletedAt(),
  },
  (t) => [
    uniqueIndex('product_variants_sku_uq').on(t.sku).where(sql`${t.deletedAt} IS NULL`),
    index('product_variants_product_idx').on(t.productId, t.position),
    index('product_variants_active_idx').on(t.productId).where(sql`${t.isActive} = true`),
    check('product_variants_price_non_negative', sql`${t.price} >= 0`),
    // A compare-at that is not above the price is not a discount; refuse it
    // rather than render a "sale" that saves nothing.
    check(
      'product_variants_compare_at_above_price',
      sql`${t.compareAtPrice} IS NULL OR ${t.compareAtPrice} > ${t.price}`
    ),
  ]
);

/* ------------------------------------------------------------------ *
 *  Product ↔ category
 * ------------------------------------------------------------------ */

export const productCategories = pgTable(
  'product_categories',
  {
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    categoryId: uuid('category_id')
      .notNull()
      // restrict: a category still holding products cannot be deleted out from
      // under them. The service reassigns or refuses.
      .references(() => categories.id, { onDelete: 'restrict' }),
    isPrimary: boolean('is_primary').notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.productId, t.categoryId] }),
    index('product_categories_category_idx').on(t.categoryId),
    // Exactly one primary category per product, enforced by the database.
    uniqueIndex('product_categories_one_primary_uq')
      .on(t.productId)
      .where(sql`${t.isPrimary} = true`),
  ]
);

/* ------------------------------------------------------------------ *
 *  Attributes
 * ------------------------------------------------------------------ */

/**
 * Attribute scope — the distinction that keeps the model honest.
 *
 *   descriptive    read on the PDP spec table (material, fit, pattern)
 *   variant_option chosen by the customer and present in `variants.options`
 *
 * Conflating the two is how catalogues end up with "Material: Cotton" rendered
 * as a buyable choice, or a size that never appears in a spec table.
 */
export const attributeScopeEnum = pgEnum('attribute_scope', ['descriptive', 'variant_option']);

export const productAttributes = pgTable(
  'product_attributes',
  {
    id: primaryId(),
    key: varchar('key', { length: 80 }).notNull(),
    label: varchar('label', { length: 120 }).notNull(),
    scope: attributeScopeEnum('scope').notNull().default('descriptive'),
    /** Drives whether this attribute appears as a storefront filter. */
    isFilterable: boolean('is_filterable').notNull().default(false),
    position: integer('position').notNull().default(0),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('product_attributes_key_uq').on(t.key),
    index('product_attributes_filterable_idx').on(t.isFilterable).where(sql`${t.isFilterable} = true`),
  ]
);

export const productAttributeValues = pgTable(
  'product_attribute_values',
  {
    id: primaryId(),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    attributeId: uuid('attribute_id')
      .notNull()
      .references(() => productAttributes.id, { onDelete: 'cascade' }),
    value: varchar('value', { length: 255 }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('product_attribute_values_uq').on(t.productId, t.attributeId, t.value),
    // Drives attribute filtering: find products by (attribute, value).
    index('product_attribute_values_lookup_idx').on(t.attributeId, t.value, t.productId),
  ]
);

/* ------------------------------------------------------------------ *
 *  Media
 * ------------------------------------------------------------------ */

export const mediaRoleEnum = pgEnum('media_role', ['gallery', 'swatch', 'lifestyle', 'size_chart']);

/**
 * Product media references.
 *
 * Only references. No binary data is stored in Postgres: image bytes in a
 * relational database bloat every backup, defeat CDN caching and cannot be
 * transformed on the fly.
 *
 * `storageKey` is provider-independent — the path within whatever bucket is
 * eventually chosen. `url` is the currently resolvable address. No storage
 * provider is configured yet, so uploads are not implemented; URLs are
 * supplied by an administrator. See docs/ARCHITECTURE.md §20.
 */
export const productImages = pgTable(
  'product_images',
  {
    id: primaryId(),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    /** Variant-specific imagery; null means it belongs to the product. */
    variantId: uuid('variant_id').references(() => productVariants.id, { onDelete: 'set null' }),
    url: text('url').notNull(),
    /** Provider-independent object key, set once a storage provider exists. */
    storageKey: text('storage_key'),
    alt: varchar('alt', { length: 300 }),
    role: mediaRoleEnum('role').notNull().default('gallery'),
    isPrimary: boolean('is_primary').notNull().default(false),
    position: integer('position').notNull().default(0),
    width: integer('width'),
    height: integer('height'),
    ...timestamps,
  },
  (t) => [
    index('product_images_product_idx').on(t.productId, t.position),
    index('product_images_variant_idx').on(t.variantId),
    // At most one primary image per product, enforced by the database.
    uniqueIndex('product_images_one_primary_uq')
      .on(t.productId)
      .where(sql`${t.isPrimary} = true`),
  ]
);

/* ------------------------------------------------------------------ *
 *  Collections
 * ------------------------------------------------------------------ */

/**
 * Editorial groupings ("Winter Essentials") that cut across the category tree.
 *
 * Separate from categories on purpose: a category is taxonomy and a product
 * belongs in exactly one place in it; a collection is merchandising and is
 * expected to overlap.
 */
export const collections = pgTable(
  'collections',
  {
    id: primaryId(),
    slug: varchar('slug', { length: 140 }).notNull(),
    title: varchar('title', { length: 200 }).notNull(),
    description: text('description'),
    heroImageUrl: text('hero_image_url'),
    isActive: boolean('is_active').notNull().default(false),
    position: integer('position').notNull().default(0),
    seoTitle: varchar('seo_title', { length: 200 }),
    seoDescription: varchar('seo_description', { length: 320 }),
    publishedAt: timestamp('published_at', { withTimezone: true, mode: 'date' }),
    ...timestamps,
    deletedAt: deletedAt(),
  },
  (t) => [
    uniqueIndex('collections_slug_uq').on(t.slug),
    index('collections_active_idx').on(t.isActive, t.position),
  ]
);

export const collectionProducts = pgTable(
  'collection_products',
  {
    collectionId: uuid('collection_id')
      .notNull()
      .references(() => collections.id, { onDelete: 'cascade' }),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    position: integer('position').notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.collectionId, t.productId] }),
    index('collection_products_product_idx').on(t.productId),
    index('collection_products_order_idx').on(t.collectionId, t.position),
  ]
);

/* ------------------------------------------------------------------ */

export const productsRelations = relations(products, ({ one, many }) => ({
  brand: one(brands, { fields: [products.brandId], references: [brands.id] }),
  variants: many(productVariants),
  images: many(productImages),
  categories: many(productCategories),
  attributeValues: many(productAttributeValues),
  collections: many(collectionProducts),
}));

export const productVariantsRelations = relations(productVariants, ({ one }) => ({
  product: one(products, { fields: [productVariants.productId], references: [products.id] }),
}));

export const categoriesRelations = relations(categories, ({ one, many }) => ({
  parent: one(categories, { fields: [categories.parentId], references: [categories.id] }),
  products: many(productCategories),
}));

export const productCategoriesRelations = relations(productCategories, ({ one }) => ({
  product: one(products, { fields: [productCategories.productId], references: [products.id] }),
  category: one(categories, { fields: [productCategories.categoryId], references: [categories.id] }),
}));

export const productImagesRelations = relations(productImages, ({ one }) => ({
  product: one(products, { fields: [productImages.productId], references: [products.id] }),
  variant: one(productVariants, {
    fields: [productImages.variantId],
    references: [productVariants.id],
  }),
}));

export const collectionsRelations = relations(collections, ({ many }) => ({
  products: many(collectionProducts),
}));

export const collectionProductsRelations = relations(collectionProducts, ({ one }) => ({
  collection: one(collections, {
    fields: [collectionProducts.collectionId],
    references: [collections.id],
  }),
  product: one(products, { fields: [collectionProducts.productId], references: [products.id] }),
}));
