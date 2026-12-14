import { env } from '@/core/config/env';
import { toNumericString, type Minor } from '@/core/money';

/**
 * Structured data and canonical URLs.
 *
 * Every URL here is absolute and built from `APP_BASE_URL`, never from the
 * request's Host header — a crawler must be told the one canonical origin,
 * and a header-derived origin is attacker-controllable.
 *
 * The JSON-LD below describes only what the catalogue actually knows. In
 * particular `availability` is omitted entirely: inventory is not modelled
 * until Phase 4, and claiming `InStock` in structured data for something that
 * might not be is a factual misstatement to shoppers and to Google, and is
 * the kind of thing that gets a merchant feed suspended.
 */

export const absoluteUrl = (path: string): string =>
  new URL(path, env.APP_BASE_URL).toString();

/** Renders a JSON-LD block. */
export function JsonLd({ data }: { data: Record<string, unknown> }) {
  return (
    <script
      type="application/ld+json"
      // The payload is built from our own database values, never from user
      // input, and JSON.stringify escapes the content.
      dangerouslySetInnerHTML={{
        __html: JSON.stringify(data).replace(/</g, '\\u003c'),
      }}
    />
  );
}

export function breadcrumbJsonLd(trail: { name: string; url: string }[]) {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: trail.map((item, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      name: item.name,
      item: absoluteUrl(item.url),
    })),
  };
}

type ProductJsonLdInput = {
  slug: string;
  title: string;
  description: string | null;
  shortDescription: string | null;
  brandName: string | null;
  currency: string;
  minPrice: Minor | null;
  maxPrice: Minor | null;
  ratingAverageBps: number;
  ratingCount: number;
  images: { url: string }[];
  variants: { sku: string }[];
};

export function productJsonLd(p: ProductJsonLdInput) {
  const url = absoluteUrl(`/product/${p.slug}`);

  const offers =
    p.minPrice === null
      ? undefined
      : p.maxPrice !== null && p.maxPrice !== p.minPrice
        ? {
            '@type': 'AggregateOffer',
            priceCurrency: p.currency,
            lowPrice: toNumericString(p.minPrice),
            highPrice: toNumericString(p.maxPrice),
            offerCount: p.variants.length,
            url,
          }
        : {
            '@type': 'Offer',
            priceCurrency: p.currency,
            price: toNumericString(p.minPrice),
            url,
          };

  return {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: p.title,
    description: p.description ?? p.shortDescription ?? undefined,
    sku: p.variants[0]?.sku,
    brand: p.brandName ? { '@type': 'Brand', name: p.brandName } : undefined,
    image: p.images.map((i) => absoluteUrl(i.url)),
    url,
    // Only emitted when real reviews exist. A rating block with zero reviews
    // is invalid structured data and reads as an attempt to fake one.
    aggregateRating:
      p.ratingCount > 0
        ? {
            '@type': 'AggregateRating',
            ratingValue: (p.ratingAverageBps / 100).toFixed(2),
            reviewCount: p.ratingCount,
          }
        : undefined,
    offers,
  };
}
