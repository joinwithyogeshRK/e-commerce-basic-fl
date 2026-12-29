import { z } from 'zod';
import { asc, eq } from 'drizzle-orm';
import { getDb, type Executor } from '@/core/db/client';
import { log } from '@/core/observability/context';
import { homeSections } from '@/modules/platform/schema';

/**
 * What the home page is made of, and in what order.
 *
 * ── Why the config is validated per kind ───────────────────────────────────
 * `config` is jsonb, so the database will accept any object. The eleven
 * kinds share almost no fields, and a renderer handed the wrong shape fails
 * at request time on a live page. So every row is parsed against the schema
 * for its own kind on the way out, and a row that does not parse is dropped
 * with a log line rather than rendered.
 *
 * Dropping rather than throwing is deliberate: one malformed section should
 * cost the shop that band, not the whole home page.
 *
 * ── Why an empty table is not an empty page ────────────────────────────────
 * `DEFAULT_SECTIONS` is the arrangement the site shipped with. A fresh
 * deployment, or one where someone has deleted every row, renders that. It
 * means the feature can go live before anyone has opened the admin screen,
 * and it means "delete everything" is recoverable rather than terminal.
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

/* ------------------------------------------------------------------ *
 *  Reads
 * ------------------------------------------------------------------ */

/** Parses one row, or returns null when its config does not fit its kind. */
export function parseSection(row: {
  id: string;
  kind: string;
  position: number;
  isVisible: boolean;
  config: unknown;
}): HomeSection | null {
  const schema = HOME_SECTION_CONFIG[row.kind as HomeSectionKind];
  if (!schema) {
    log().error('home_section.unknown_kind', { id: row.id, kind: row.kind });
    return null;
  }
  const parsed = schema.safeParse(row.config);
  if (!parsed.success) {
    log().error('home_section.malformed_config', {
      id: row.id,
      kind: row.kind,
      issues: parsed.error.issues.length,
    });
    return null;
  }
  return {
    id: row.id,
    kind: row.kind,
    position: row.position,
    isVisible: row.isVisible,
    config: parsed.data,
  } as HomeSection;
}

/**
 * Every section, in drawing order.
 *
 * `includeHidden` is for the admin screen, which must show a hidden section
 * in order to let someone turn it back on. The storefront never passes it.
 */
export async function listHomeSections(
  { includeHidden = false }: { includeHidden?: boolean } = {},
  exec: Executor = getDb()
): Promise<HomeSection[]> {
  const d = exec as ReturnType<typeof getDb>;

  const rows = await d
    .select({
      id: homeSections.id,
      kind: homeSections.kind,
      position: homeSections.position,
      isVisible: homeSections.isVisible,
      config: homeSections.config,
    })
    .from(homeSections)
    .orderBy(asc(homeSections.position));

  if (rows.length === 0) {
    // Nothing configured. The page it shipped with, not a blank page.
    return DEFAULT_SECTIONS.map((s, i) => ({ ...s, id: `default-${i}` }) as HomeSection);
  }

  const parsed = rows.map(parseSection).filter((s): s is HomeSection => s !== null);
  return includeHidden ? parsed : parsed.filter((s) => s.isVisible);
}

/** True when an operator has taken control; false while defaults apply. */
export async function homeSectionsConfigured(exec: Executor = getDb()): Promise<boolean> {
  const d = exec as ReturnType<typeof getDb>;
  const [row] = await d.select({ id: homeSections.id }).from(homeSections).limit(1);
  return Boolean(row);
}

/** Writes the shipped arrangement into the table, so it can be edited. */
export async function seedHomeSections(
  actorUserId: string | null,
  exec: Executor = getDb()
): Promise<HomeSection[]> {
  const d = exec as ReturnType<typeof getDb>;
  await d.delete(homeSections);
  await d.insert(homeSections).values(
    DEFAULT_SECTIONS.map((s) => ({
      kind: s.kind,
      position: s.position,
      isVisible: s.isVisible,
      config: s.config as Record<string, unknown>,
      updatedBy: actorUserId,
    }))
  );
  return listHomeSections({ includeHidden: true }, d);
}

/** Removes one section. */
export async function deleteHomeSection(id: string, exec: Executor = getDb()): Promise<void> {
  const d = exec as ReturnType<typeof getDb>;
  await d.delete(homeSections).where(eq(homeSections.id, id));
}
