import { toNumericString, type Minor } from '@/core/money';
import type { ProductCard } from './repository';

/**
 * API representation of catalogue entities.
 *
 * Money crosses the wire as a decimal string, never a JSON number. A price is
 * exact in the database (`numeric`) and exact in the domain (integer minor
 * units); serialising it as a float is the one step that could make it
 * inexact, and `JSON.parse` would hand the client back something that is not
 * quite the price.
 *
 * These functions are also the allow-list: a field a customer should not see
 * cannot leak by being added to a table, because nothing is spread wholesale
 * into a response.
 */

const money = (value: Minor | null | undefined): string | null =>
  value === null || value === undefined ? null : toNumericString(value);

export function serializeProductCard(p: ProductCard) {
  return {
    id: p.id,
    slug: p.slug,
    title: p.title,
    shortDescription: p.shortDescription,
    productType: p.productType,
    price: {
      from: money(p.minPrice),
      to: money(p.maxPrice),
      compareAt: money(p.compareAtPrice),
      currency: p.currency,
      onSale: p.onSale,
    },
    image: p.primaryImageUrl ? { url: p.primaryImageUrl, alt: p.primaryImageAlt } : null,
    /**
     * The hover frame, the colours and the sizes.
     *
     * These were omitted when the endpoint only fed "related products". It
     * now also feeds the appended pages of the listing grid, and a card that
     * arrives on scroll sits in the same row as one rendered on the server —
     * so withholding them did not make the payload lean, it made the later
     * rows quietly less capable than the earlier ones.
     */
    hoverImage: p.secondaryImageUrl,
    inStock: p.inStock,
    swatches: p.swatchHexes,
    variants: p.variants.map((v) => ({
      id: v.id,
      sku: v.sku,
      price: money(v.price as Minor),
      compareAt: money(v.compareAtPrice as Minor | null),
      currency: v.currency,
      options: v.options,
      isActive: v.isActive,
    })),
    createdAt: p.createdAt.toISOString(),
  };
}

type DetailInput = {
  id: string;
  slug: string;
  title: string;
  shortDescription: string | null;
  description: string | null;
  status: string;
  productType: string;
  minPrice: Minor | null;
  maxPrice: Minor | null;
  currency: string;
  onSale: boolean;
  seoTitle: string | null;
  seoDescription: string | null;
  ratingAverageBps: number;
  ratingCount: number;
  version: number;
  publishedAt: Date | null;
  brandName: string | null;
  brandSlug: string | null;
  variants: {
    id: string;
    sku: string;
    title: string | null;
    price: Minor;
    compareAtPrice: Minor | null;
    currency: string;
    options: Record<string, string>;
    weightGrams: number | null;
    isActive: boolean;
    position: number;
    version: number;
  }[];
  images: {
    id: string;
    url: string;
    alt: string | null;
    role: string;
    isPrimary: boolean;
    position: number;
    variantId: string | null;
    width: number | null;
    height: number | null;
  }[];
  categories: { id: string; slug: string; name: string; path: string; isPrimary: boolean }[];
  attributes: { id: string; key: string; label: string; scope: string; value: string }[];
};

export function serializeProductDetail(p: DetailInput) {
  return {
    id: p.id,
    slug: p.slug,
    title: p.title,
    shortDescription: p.shortDescription,
    description: p.description,
    status: p.status,
    productType: p.productType,
    brand: p.brandName ? { name: p.brandName, slug: p.brandSlug } : null,
    price: {
      from: money(p.minPrice),
      to: money(p.maxPrice),
      currency: p.currency,
      onSale: p.onSale,
    },
    // Basis points, not a float: 4.35 stars is stored as 435 so the average
    // cannot drift through repeated floating-point recomputation.
    rating: p.ratingCount > 0 ? { average: p.ratingAverageBps / 100, count: p.ratingCount } : null,
    variants: p.variants.map((v) => ({
      id: v.id,
      sku: v.sku,
      title: v.title,
      price: toNumericString(v.price),
      compareAtPrice: money(v.compareAtPrice),
      currency: v.currency,
      options: v.options,
      isActive: v.isActive,
      position: v.position,
      version: v.version,
    })),
    images: p.images.map((i) => ({
      id: i.id,
      url: i.url,
      alt: i.alt,
      role: i.role,
      isPrimary: i.isPrimary,
      position: i.position,
      variantId: i.variantId,
      width: i.width,
      height: i.height,
    })),
    categories: p.categories.map((c) => ({
      slug: c.slug,
      name: c.name,
      isPrimary: c.isPrimary,
    })),
    // Only descriptive attributes reach the storefront spec table; the
    // variant-defining ones are already expressed in `variants[].options`,
    // and showing both renders the same choice twice.
    specifications: p.attributes
      .filter((a) => a.scope === 'descriptive')
      .map((a) => ({ key: a.key, label: a.label, value: a.value })),
    seo: {
      title: p.seoTitle ?? p.title,
      description: p.seoDescription ?? p.shortDescription,
    },
    version: p.version,
    publishedAt: p.publishedAt?.toISOString() ?? null,
  };
}
