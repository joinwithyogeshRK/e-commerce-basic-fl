import { z } from 'zod';

/**
 * The home page's section kinds, their config schemas, and the arrangement
 * the site ships with.
 *
 * ── Why this is separate from the module that reads the database ───────────
 * The admin screen is a client component and needs the kinds, the labels and
 * the schemas to build its forms. Importing the reader would pull
 * `core/db/client` — and with it `pg`, `dns` and `net` — into the browser
 * bundle, which does not merely bloat it: the build fails outright. Shapes
 * live here; anything that touches a connection lives in
 * `home-sections.ts`, which re-exports this file so server code has one
 * import.
 *
 * ── Why the config is validated per kind ───────────────────────────────────
 * `config` is jsonb, so the database will accept any object. The eleven
 * kinds share almost no fields, and a renderer handed the wrong shape fails
 * at request time on a live page. Every row is parsed against the schema for
 * its own kind on the way out.
 */

/* ------------------------------------------------------------------ *
 *  Config schemas, one per kind
 * ------------------------------------------------------------------ */

/** Any internal path, or an absolute URL. Rejects javascript: and friends. */
const href = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .refine((v) => v.startsWith('/') || /^https?:\/\//i.test(v), 'Must be a path or an http(s) URL.');

/** A path under /public, or an absolute URL. */
const imagePath = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .refine((v) => v.startsWith('/') || /^https?:\/\//i.test(v), 'Must be a path or an http(s) URL.');

const heroConfig = z.object({
  eyebrow: z.string().trim().max(60).optional(),
  /** Split so the highlighted words can be styled without parsing markup. */
  headlineLead: z.string().trim().min(1).max(80),
  headlineAccent: z.string().trim().max(80).optional(),
  subhead: z.string().trim().max(160).optional(),
  note: z.string().trim().max(200).optional(),
  ctaLabel: z.string().trim().max(40).optional(),
  ctaHref: href.optional(),
});

const categoryBandConfig = z.object({
  eyebrow: z.string().trim().max(60).optional(),
  /**
   * Which categories to show, in order, each with its own art.
   *
   * Empty means "work it out from the catalogue", which is what the page
   * does today: the busiest leaf categories, in product-count order. An
   * explicit list is a merchandising decision and overrides that.
   */
  tiles: z
    .array(
      z.object({
        categorySlug: z.string().trim().min(1).max(140),
        /** Overrides the category's name on the tile. */
        label: z.string().trim().max(60).optional(),
        image: imagePath.optional(),
      })
    )
    .max(8)
    .default([]),
  /** How many to show when `tiles` is empty. */
  autoLimit: z.number().int().min(1).max(8).default(5),
});

const promoBannerConfig = z.object({
  note: z.string().trim().min(1).max(240),
  ctaLabel: z.string().trim().max(40),
  ctaHref: href,
  image: imagePath,
  alt: z.string().trim().max(200).default(''),
});

const productGridConfig = z.object({
  title: z.string().trim().min(1).max(60),
  ctaLabel: z.string().trim().max(40),
  ctaHref: href,
  /**
   * Where the products come from.
   *
   * `newest` and `on_sale` are queries, so the band keeps itself current
   * without anyone touching it. `collection` and `category` pin it to a
   * curated set. `manual` is a hand-picked list of slugs — the "put these
   * exact clothes in this section" case.
   */
  source: z.enum(['newest', 'on_sale', 'collection', 'category', 'manual']).default('newest'),
  collectionSlug: z.string().trim().max(140).optional(),
  categorySlug: z.string().trim().max(140).optional(),
  productSlugs: z.array(z.string().trim().min(1).max(160)).max(12).default([]),
  limit: z.number().int().min(1).max(12).default(5),
});

const spotlightConfig = z.object({
  eyebrow: z.string().trim().max(60).optional(),
  /** Pins the spotlight to one product. Empty means "the newest". */
  productSlug: z.string().trim().max(160).optional(),
  /** Overrides the product's own title on the banner. */
  title: z.string().trim().max(80).optional(),
  image: imagePath.optional(),
  alt: z.string().trim().max(200).default(''),
  videoMp4: imagePath.optional(),
  videoWebm: imagePath.optional(),
  videoPoster: imagePath.optional(),
});

const discoverConfig = z.object({
  title: z.string().trim().min(1).max(60),
  cards: z
    .array(
      z.object({
        collectionSlug: z.string().trim().min(1).max(140),
        label: z.string().trim().max(60).optional(),
        image: imagePath.optional(),
      })
    )
    .max(8)
    .default([]),
  autoLimit: z.number().int().min(1).max(8).default(4),
});

const reviewsConfig = z.object({
  title: z.string().trim().min(1).max(60),
});

const feedConfig = z.object({
  title: z.string().trim().min(1).max(60),
  images: z
    .array(z.object({ src: imagePath, alt: z.string().trim().max(200).default('') }))
    .max(24)
    .default([]),
});

const editorialConfig = z.object({
  eyebrow: z.string().trim().max(80).optional(),
  headline: z.string().trim().min(1).max(120),
  body: z.string().trim().max(600).optional(),
  ctaLabel: z.string().trim().max(40).optional(),
  ctaHref: href.optional(),
  imageA: imagePath.optional(),
  imageB: imagePath.optional(),
});

const stylePillsConfig = z.object({
  title: z.string().trim().min(1).max(60),
});

const marqueeConfig = z.object({
  items: z.array(z.string().trim().min(1).max(60)).min(1).max(12),
});

export const HOME_SECTION_CONFIG = {
  hero: heroConfig,
  category_band: categoryBandConfig,
  promo_banner: promoBannerConfig,
  product_grid: productGridConfig,
  spotlight: spotlightConfig,
  discover: discoverConfig,
  reviews: reviewsConfig,
  feed: feedConfig,
  editorial: editorialConfig,
  style_pills: stylePillsConfig,
  marquee: marqueeConfig,
} as const;

export type HomeSectionKind = keyof typeof HOME_SECTION_CONFIG;

export const HOME_SECTION_KINDS = Object.keys(HOME_SECTION_CONFIG) as HomeSectionKind[];

/** A section as the storefront receives it: kind, and a config known good. */
export type HomeSection = {
  [K in HomeSectionKind]: {
    id: string;
    kind: K;
    position: number;
    isVisible: boolean;
    config: z.infer<(typeof HOME_SECTION_CONFIG)[K]>;
  };
}[HomeSectionKind];

/** Human names for the admin screen. */
export const HOME_SECTION_LABEL: Record<HomeSectionKind, string> = {
  hero: 'Hero',
  category_band: 'Category band',
  promo_banner: 'Promo banner',
  product_grid: 'Product grid',
  spotlight: 'Spotlight',
  discover: 'Discover cards',
  reviews: 'Reviews band',
  feed: 'Social feed',
  editorial: 'Editorial',
  style_pills: 'Style pills',
  marquee: 'Marquee',
};

/* ------------------------------------------------------------------ *
 *  The arrangement the site ships with
 * ------------------------------------------------------------------ */

/**
 * Exactly what the home page renders today, expressed as rows.
 *
 * Kept in step with the page by the test that renders both and compares. If
 * someone edits the page without editing this, that test fails — which is
 * the point: the fallback must stay a faithful fallback, not drift into a
 * second, worse home page nobody looks at.
 */
export const DEFAULT_SECTIONS: Omit<HomeSection, 'id'>[] = [
  { kind: 'hero', position: 0, isVisible: true, config: heroConfig.parse({
    headlineLead: 'Built to be',
    headlineAccent: 'worn hard',
    subhead: 'Engineered fabrics · Considered fit · Short runs',
    note: 'Made to outlast the season you bought it in.',
  }) },
  { kind: 'category_band', position: 1, isVisible: true, config: categoryBandConfig.parse({
    eyebrow: 'Start here',
    tiles: [],
    autoLimit: 5,
  }) },
  { kind: 'promo_banner', position: 2, isVisible: true, config: promoBannerConfig.parse({
    note: 'Short runs, cut and finished properly. When a colour is gone, it is gone.',
    ctaLabel: 'See what is new',
    ctaHref: '/shop?sort=newest',
    image: '/brand/training-floor.jpg',
    alt: 'Six people on a weights floor, all wearing pieces from the range',
  }) },
  { kind: 'product_grid', position: 3, isVisible: true, config: productGridConfig.parse({
    title: 'New arrival',
    ctaLabel: 'See all new in',
    ctaHref: '/shop?sort=newest',
    source: 'newest',
    limit: 5,
  }) },
  { kind: 'spotlight', position: 4, isVisible: true, config: spotlightConfig.parse({
    eyebrow: 'In focus',
    image: '/brand/banner-split.jpg',
    videoMp4: '/video/spotlight.mp4',
    videoWebm: '/video/spotlight.webm',
    videoPoster: '/video/spotlight-poster.jpg',
  }) },
  { kind: 'discover', position: 5, isVisible: true, config: discoverConfig.parse({
    title: 'Discover the latest',
    cards: [],
    autoLimit: 4,
  }) },
  { kind: 'reviews', position: 6, isVisible: true, config: reviewsConfig.parse({
    title: 'Words on the street',
  }) },
  { kind: 'product_grid', position: 7, isVisible: true, config: productGridConfig.parse({
    title: 'On sale',
    ctaLabel: 'All reductions',
    ctaHref: '/shop?onSale=1',
    source: 'on_sale',
    limit: 5,
  }) },
  { kind: 'feed', position: 8, isVisible: true, config: feedConfig.parse({
    title: 'On the feed',
    images: [],
  }) },
  { kind: 'editorial', position: 9, isVisible: true, config: editorialConfig.parse({
    headline: 'Room to move. Space to be.',
  }) },
  { kind: 'style_pills', position: 10, isVisible: true, config: stylePillsConfig.parse({
    title: 'Find your fit',
  }) },
  { kind: 'marquee', position: 11, isVisible: true, config: marqueeConfig.parse({
    items: ['Short runs', 'Checked by hand', 'Built to be worn hard', 'Made to last'],
  }) },
];

