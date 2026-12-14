import type { MetadataRoute } from 'next';
import { env } from '@/core/config/env';
import { absoluteUrl } from '@/modules/catalog/seo';

/**
 * Crawler policy.
 *
 * Non-production environments disallow everything. A staging storefront that
 * is indexable competes with production for ranking and exposes unreleased
 * products, and it is far easier to prevent than to get de-indexed afterwards.
 */
export default function robots(): MetadataRoute.Robots {
  if (env.APP_ENV !== 'production') {
    return { rules: [{ userAgent: '*', disallow: '/' }] };
  }

  return {
    rules: [
      {
        userAgent: '*',
        allow: '/',
        disallow: [
          '/api/',
          '/admin/',
          '/account/',
          '/checkout/',
          '/cart',
          '/search', // no stable content; indexing it creates near-duplicates
        ],
      },
    ],
    sitemap: absoluteUrl('/sitemap.xml'),
    host: env.APP_BASE_URL,
  };
}
