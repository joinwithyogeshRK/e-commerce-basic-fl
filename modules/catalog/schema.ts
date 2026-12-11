import { relations, sql } from 'drizzle-orm';
import {
  boolean,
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
import { sellers } from '@/modules/sellers/schema';

export const productStatusEnum = pgEnum('product_status', [
  'draft',
  'pending_review',
  'active',
  'archived',
]);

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
  (t) => [uniqueIndex('brands_slug_uq').on(t.slug), index('brands_name_idx').on(t.name)]
);

/**
 * Self-referencing category tree. `path` holds the materialised ancestor chain
 * so a storefront can fetch a whole subtree with one indexed prefix scan
 * instead of a recursive CTE on every category page.
 */
export const categories = pgTable(
  'categories',
  {
    id: primaryId(),
    parentId: uuid('parent_id'),
    slug: varchar('slug', { length: 140 }).notNull(),
    name: varchar('name', { length: 200 }).notNull(),
    description: text('description'),
    path: text('path').notNull(),
    depth: integer('depth').notNull().default(0),
    position: integer('position').notNull().default(0),
    isActive: boolean('is_active').notNull().default(true),
    ...timestamps,
    deletedAt: deletedAt(),
  },
  (t) => [
    uniqueIndex('categories_slug_uq').on(t.slug),
    index('categories_parent_idx').on(t.parentId),
    index('categories_path_idx').on(t.path),
  ]
);

/**
 * A product is the merchandising unit shown on a PDP. It never carries stock
 * or a sellable price — those belong to variants, because a size/colour is
 * what a customer actually buys and what a warehouse actually counts.
 */
export const products = pgTable(
  'products',
  {
    id: primaryId(),
    sellerId: uuid('seller_id')
      .notNull()
      .references(() => sellers.id, { onDelete: 'restrict' }),
    brandId: uuid('brand_id').references(() => brands.id, { onDelete: 'set null' }),
    slug: varchar('slug', { length: 180 }).notNull(),
    title: varchar('title', { length: 300 }).notNull(),
    description: text('description'),
    status: productStatusEnum('status').notNull().default('draft'),
    /** Denormalised from variants for list sorting; recomputed on variant write. */
    minPrice: money('min_price'),
    maxPrice: money('max_price'),
    currency: varchar('currency', { length: 3 }).notNull().default('INR'),
    ratingAverageBps: integer('rating_average_bps').notNull().default(0),
    ratingCount: integer('rating_count').notNull().default(0),
    /** Optimistic concurrency guard for concurrent seller/admin edits. */
    version: integer('version').notNull().default(1),
    publishedAt: timestamp('published_at', { withTimezone: true, mode: 'date' }),
    ...timestamps,
    deletedAt: deletedAt(),
  },
  (t) => [
    uniqueIndex('products_slug_uq').on(t.slug),
    index('products_seller_idx').on(t.sellerId, t.status),
    index('products_brand_idx').on(t.brandId),
    // Storefront list query: active products newest first.
    index('products_active_created_idx')
      .on(t.status, t.createdAt)
      .where(sql`${t.deletedAt} IS NULL`),
  ]
);

/**
 * The sellable unit. SKU is unique per seller, not globally, so two sellers
 * may legitimately use the same internal code.
 */
export const productVariants = pgTable(
  'product_variants',
  {
    id: primaryId(),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    sellerId: uuid('seller_id')
      .notNull()
      .references(() => sellers.id, { onDelete: 'restrict' }),
    sku: varchar('sku', { length: 80 }).notNull(),
    title: varchar('title', { length: 200 }),
    price: money('price').notNull(),
    compareAtPrice: money('compare_at_price'),
    currency: varchar('currency', { length: 3 }).notNull().default('INR'),
    /** Selected option values, e.g. { size: "M", colour: "Ink" }. */
    options: jsonb('options').$type<Record<string, string>>().notNull().default({}),
    weightGrams: integer('weight_grams'),
    isActive: boolean('is_active').notNull().default(true),
    position: integer('position').notNull().default(0),
    version: integer('version').notNull().default(1),
    ...timestamps,
    deletedAt: deletedAt(),
  },
  (t) => [
    uniqueIndex('product_variants_seller_sku_uq').on(t.sellerId, t.sku),
    index('product_variants_product_idx').on(t.productId),
  ]
);

export const productCategories = pgTable(
  'product_categories',
  {
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    categoryId: uuid('category_id')
      .notNull()
      .references(() => categories.id, { onDelete: 'cascade' }),
    isPrimary: boolean('is_primary').notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.productId, t.categoryId] }),
    index('product_categories_category_idx').on(t.categoryId),
  ]
);

export const productImages = pgTable(
  'product_images',
  {
    id: primaryId(),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    variantId: uuid('variant_id').references(() => productVariants.id, { onDelete: 'set null' }),
    url: text('url').notNull(),
    alt: varchar('alt', { length: 300 }),
    position: integer('position').notNull().default(0),
    width: integer('width'),
    height: integer('height'),
    createdAt: createdAt(),
  },
  (t) => [index('product_images_product_idx').on(t.productId, t.position)]
);

/** Attribute dictionary — `size`, `colour`, `material`. */
export const productAttributes = pgTable(
  'product_attributes',
  {
    id: primaryId(),
    key: varchar('key', { length: 80 }).notNull(),
    label: varchar('label', { length: 120 }).notNull(),
    isVariantDefining: boolean('is_variant_defining').notNull().default(false),
    ...timestamps,
  },
  (t) => [uniqueIndex('product_attributes_key_uq').on(t.key)]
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
    index('product_attribute_values_lookup_idx').on(t.attributeId, t.value),
  ]
);

/* ------------------------------------------------------------------ */

export const productsRelations = relations(products, ({ one, many }) => ({
  seller: one(sellers, { fields: [products.sellerId], references: [sellers.id] }),
  brand: one(brands, { fields: [products.brandId], references: [brands.id] }),
  variants: many(productVariants),
  images: many(productImages),
  categories: many(productCategories),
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
