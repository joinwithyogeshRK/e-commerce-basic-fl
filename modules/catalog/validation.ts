import { z } from 'zod';
import { SUPPORTED_CURRENCIES } from '@/core/money';
import { isValidSlug } from './slug';

/**
 * The catalogue's input contract.
 *
 * These schemas are the only thing that converts untrusted HTTP input into
 * domain values. Frontend validation exists for ergonomics; this exists for
 * correctness, and every admin and storefront route parses through it before
 * a service sees a field.
 *
 * Money arrives as a decimal string ("1999.00"), never a JSON number: a
 * float cannot represent every two-decimal value exactly, and the one place
 * that error enters a system is the parse boundary.
 */

/* ------------------------------------------------------------------ *
 *  Primitives
 * ------------------------------------------------------------------ */

export const uuidSchema = z.uuid();

export const slugSchema = z
  .string()
  .trim()
  .min(1)
  .max(140)
  .refine(isValidSlug, 'Must be lowercase alphanumeric words separated by single hyphens.');

/** Decimal money string with at most two fractional digits. */
export const moneySchema = z
  .string()
  .trim()
  .regex(/^\d{1,10}(\.\d{1,2})?$/, 'Must be a decimal amount such as "1999.00".');

export const currencySchema = z.enum(SUPPORTED_CURRENCIES);

export const productStatusSchema = z.enum(['draft', 'active', 'archived']);
export const productTypeSchema = z.enum(['apparel', 'footwear', 'accessory', 'other']);
export const mediaRoleSchema = z.enum(['gallery', 'swatch', 'lifestyle', 'size_chart']);
export const attributeScopeSchema = z.enum(['descriptive', 'variant_option']);

/**
 * Media URL.
 *
 * Restricted to http(s) so a stored `javascript:` or `data:` URL can never be
 * rendered into an `href`/`src` on the storefront. The catalogue is
 * administrator-authored, but an admin account is exactly the thing an
 * attacker tries to reach, so the boundary refuses the shape outright.
 */
export const mediaUrlSchema = z
  .string()
  .trim()
  .max(2048)
  .refine((value) => {
    try {
      const { protocol } = new URL(value);
      return protocol === 'http:' || protocol === 'https:';
    } catch {
      return false;
    }
  }, 'Must be an absolute http(s) URL.');

/** Variant selections: `{ size: "M", colour: "Ink" }`. */
export const variantOptionsSchema = z
  .record(
    z.string().trim().min(1).max(40),
    z.string().trim().min(1).max(80)
  )
  .refine((o) => Object.keys(o).length <= 6, 'A variant may define at most 6 options.');

/* ------------------------------------------------------------------ *
 *  Variants
 * ------------------------------------------------------------------ */

const variantCore = {
  sku: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .regex(/^[A-Za-z0-9][A-Za-z0-9._/-]*$/, 'SKU may contain letters, digits and . _ / -'),
  title: z.string().trim().min(1).max(200).optional(),
  price: moneySchema,
  compareAtPrice: moneySchema.nullish(),
  currency: currencySchema.default('INR'),
  options: variantOptionsSchema.default({}),
  weightGrams: z.int().min(0).max(1_000_000).nullish(),
  isActive: z.boolean().default(true),
  position: z.int().min(0).max(10_000).default(0),
};

/**
 * A compare-at price that is not strictly above the price is not a discount.
 * The database enforces this too; refusing it here produces a field-level
 * message instead of a constraint violation.
 */
const comparePriceAbovePrice = (v: { price: string; compareAtPrice?: string | null }) =>
  v.compareAtPrice == null || Number(v.compareAtPrice) > Number(v.price);

export const createVariantSchema = z
  .object(variantCore)
  .refine(comparePriceAbovePrice, {
    message: 'compareAtPrice must be greater than price.',
    path: ['compareAtPrice'],
  });

export const updateVariantSchema = z
  .object({
    ...variantCore,
    sku: variantCore.sku.optional(),
    price: moneySchema.optional(),
    currency: currencySchema.optional(),
    options: variantOptionsSchema.optional(),
    isActive: z.boolean().optional(),
    position: z.int().min(0).max(10_000).optional(),
    /** Optimistic concurrency token from the record being edited. */
    version: z.int().min(1),
  })
  .refine(
    (v) => v.price === undefined || comparePriceAbovePrice({ ...v, price: v.price }),
    { message: 'compareAtPrice must be greater than price.', path: ['compareAtPrice'] }
  );

/* ------------------------------------------------------------------ *
 *  Products
 * ------------------------------------------------------------------ */

const productCore = {
  title: z.string().trim().min(1).max(300),
  slug: slugSchema.optional(),
  shortDescription: z.string().trim().max(400).nullish(),
  description: z.string().trim().max(20_000).nullish(),
  productType: productTypeSchema.default('apparel'),
  brandId: uuidSchema.nullish(),
  currency: currencySchema.default('INR'),
  seoTitle: z.string().trim().max(200).nullish(),
  seoDescription: z.string().trim().max(320).nullish(),
  categoryIds: z.array(uuidSchema).max(20).default([]),
  primaryCategoryId: uuidSchema.nullish(),
  collectionIds: z.array(uuidSchema).max(20).default([]),
};

export const createProductSchema = z
  .object({
    ...productCore,
    /** Variants may be supplied inline so a product is created complete. */
    variants: z.array(createVariantSchema).max(100).default([]),
  })
  .refine(
    (p) => p.primaryCategoryId == null || p.categoryIds.includes(p.primaryCategoryId),
    {
      message: 'primaryCategoryId must be one of categoryIds.',
      path: ['primaryCategoryId'],
    }
  )
  .refine(
    (p) => new Set(p.variants.map((v) => v.sku)).size === p.variants.length,
    { message: 'Variant SKUs must be unique within a product.', path: ['variants'] }
  );

export const updateProductSchema = z
  .object({
    ...productCore,
    title: productCore.title.optional(),
    productType: productTypeSchema.optional(),
    currency: currencySchema.optional(),
    categoryIds: z.array(uuidSchema).max(20).optional(),
    collectionIds: z.array(uuidSchema).max(20).optional(),
    version: z.int().min(1),
  })
  .refine(
    (p) =>
      p.primaryCategoryId == null ||
      p.categoryIds === undefined ||
      p.categoryIds.includes(p.primaryCategoryId),
    { message: 'primaryCategoryId must be one of categoryIds.', path: ['primaryCategoryId'] }
  );

/**
 * The single option-less variant of a product with nothing to choose.
 *
 * `price` is required and never derived: a scarf's price is a business fact,
 * not something the system may invent on an administrator's behalf.
 */
export const defaultVariantSchema = z.object({
  price: moneySchema,
  compareAtPrice: moneySchema.nullish(),
  sku: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .regex(/^[A-Za-z0-9][A-Za-z0-9._/-]*$/, 'SKU may contain letters, digits and . _ / -')
    .nullish(),
});

export const publishProductSchema = z.object({ version: z.int().min(1) });
export const archiveProductSchema = z.object({ version: z.int().min(1) });

/* ------------------------------------------------------------------ *
 *  Categories & collections
 * ------------------------------------------------------------------ */

export const createCategorySchema = z.object({
  name: z.string().trim().min(1).max(200),
  slug: slugSchema.optional(),
  parentId: uuidSchema.nullish(),
  description: z.string().trim().max(5_000).nullish(),
  imageUrl: mediaUrlSchema.nullish(),
  position: z.int().min(0).max(10_000).default(0),
  isActive: z.boolean().default(true),
  seoTitle: z.string().trim().max(200).nullish(),
  seoDescription: z.string().trim().max(320).nullish(),
});

export const updateCategorySchema = createCategorySchema.partial().extend({
  // `parentId: null` means "make this a root category", which is different
  // from omitting the field. Zod cannot distinguish those in a `.partial()`,
  // so the service treats an explicit null as a move to root.
  name: z.string().trim().min(1).max(200).optional(),
});

export const createCollectionSchema = z.object({
  title: z.string().trim().min(1).max(200),
  slug: slugSchema.optional(),
  description: z.string().trim().max(5_000).nullish(),
  heroImageUrl: mediaUrlSchema.nullish(),
  isActive: z.boolean().default(false),
  position: z.int().min(0).max(10_000).default(0),
  seoTitle: z.string().trim().max(200).nullish(),
  seoDescription: z.string().trim().max(320).nullish(),
  productIds: z.array(uuidSchema).max(500).default([]),
});

export const updateCollectionSchema = createCollectionSchema.partial();

/* ------------------------------------------------------------------ *
 *  Media
 * ------------------------------------------------------------------ */

export const createImageSchema = z.object({
  url: mediaUrlSchema,
  variantId: uuidSchema.nullish(),
  alt: z.string().trim().max(300).nullish(),
  role: mediaRoleSchema.default('gallery'),
  isPrimary: z.boolean().default(false),
  position: z.int().min(0).max(1_000).default(0),
  width: z.int().min(1).max(20_000).nullish(),
  height: z.int().min(1).max(20_000).nullish(),
});

/**
 * Changing one image after the fact.
 *
 * `isPrimary` only ever promotes — see `updateProductImage`. There is no
 * field for demoting, because a product with photographs and no main one is
 * not a state anybody wants to be able to ask for.
 */
export const updateImageSchema = z.object({
  alt: z.string().trim().max(300).nullish(),
  isPrimary: z.literal(true).optional(),
  /**
   * Which variant this photograph belongs to, or null for the whole product.
   *
   * In practice it belongs to a COLOUR — see `updateProductImage` — but the
   * column points at one variant row, so the screen sends the id of a
   * variant in that colour and the storefront reads it back by colour.
   */
  variantId: uuidSchema.nullish(),
});

export const reorderImagesSchema = z.object({
  order: z.array(uuidSchema).min(1).max(100),
});

/* ------------------------------------------------------------------ *
 *  Attributes
 * ------------------------------------------------------------------ */

export const createAttributeSchema = z.object({
  key: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .regex(/^[a-z][a-z0-9_]*$/, 'Attribute keys are lower_snake_case.'),
  label: z.string().trim().min(1).max(120),
  scope: attributeScopeSchema.default('descriptive'),
  isFilterable: z.boolean().default(false),
  position: z.int().min(0).max(1_000).default(0),
});

export const setAttributeValuesSchema = z.object({
  values: z
    .array(
      z.object({
        attributeId: uuidSchema,
        value: z.string().trim().min(1).max(255),
      })
    )
    .max(100),
});

/* ------------------------------------------------------------------ *
 *  Queries
 * ------------------------------------------------------------------ */

/**
 * Query strings arrive as strings; these coerce and bound them.
 *
 * `limit` is capped at 60. An uncapped page size is a denial-of-service
 * vector dressed up as a feature — one request for 100,000 rows can exhaust
 * a connection's memory.
 */
const csvUuids = z
  .string()
  .transform((s) => s.split(',').map((x) => x.trim()).filter(Boolean))
  .pipe(z.array(uuidSchema).max(20));

export const productListQuerySchema = z.object({
  category: slugSchema.optional(),
  collection: slugSchema.optional(),
  q: z.string().trim().min(1).max(120).optional(),
  type: productTypeSchema.optional(),
  minPrice: moneySchema.optional(),
  maxPrice: moneySchema.optional(),
  onSale: z.stringbool().optional(),
  attributeValues: csvUuids.optional(),
  /**
   * Sort keys, one per option the storefront offers.
   *
   * `relevance` only has a relevance signal when `q` is present; without a
   * search term it falls back to newest, which is what the listing already
   * did and what the rail's help text says.
   *
   * `best_selling` is counted from order lines, so it ranks by what has
   * actually been bought rather than by a merchandising field nobody
   * maintains.
   */
  sort: z
    .enum([
      'relevance',
      'best_selling',
      'title_asc',
      'title_desc',
      'price_asc',
      'price_desc',
      'oldest',
      'newest',
    ])
    .default('newest'),
  /**
   * Stock filter. Both values together means "either", which is the same as
   * no filter at all — the storefront sends neither in that case, but a
   * hand-written URL may send both and must not return nothing.
   */
  availability: z
    .string()
    .transform((v) => v.split(',').map((x) => x.trim()).filter(Boolean))
    .pipe(z.array(z.enum(['in_stock', 'out_of_stock'])).max(2))
    .optional(),
  /** Opaque keyset cursor from the previous page. */
  cursor: z.string().trim().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(60).default(24),
});

export const adminProductListQuerySchema = z.object({
  status: productStatusSchema.optional(),
  q: z.string().trim().min(1).max(120).optional(),
  category: uuidSchema.optional(),
  cursor: z.string().trim().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  includeDeleted: z.stringbool().default(false),
});

export const slugParamSchema = z.object({ slug: slugSchema });
export const productIdParamSchema = z.object({ productId: uuidSchema });
export const variantIdParamSchema = z.object({
  productId: uuidSchema,
  variantId: uuidSchema,
});

export type CreateProductInput = z.infer<typeof createProductSchema>;
export type UpdateProductInput = z.infer<typeof updateProductSchema>;
export type CreateVariantInput = z.infer<typeof createVariantSchema>;
export type UpdateVariantInput = z.infer<typeof updateVariantSchema>;
export type CreateCategoryInput = z.infer<typeof createCategorySchema>;
export type UpdateCategoryInput = z.infer<typeof updateCategorySchema>;
export type CreateCollectionInput = z.infer<typeof createCollectionSchema>;
export type UpdateCollectionInput = z.infer<typeof updateCollectionSchema>;
export type CreateImageInput = z.infer<typeof createImageSchema>;
export type UpdateImageInput = z.infer<typeof updateImageSchema>;
export type DefaultVariantInput = z.infer<typeof defaultVariantSchema>;
export type ProductListQuery = z.infer<typeof productListQuerySchema>;
export type AdminProductListQuery = z.infer<typeof adminProductListQuerySchema>;
