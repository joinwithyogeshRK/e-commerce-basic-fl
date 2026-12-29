import { money } from '@/lib/format';
import { loadShopData, parseQuery } from '@/modules/catalog/page-data';
import type { HomeSection } from '@/modules/platform/home-sections';
import type { ProductCardData } from '@/components/shop/ProductCard';
import Hero from '@/components/home/Hero';
import Marquee from '@/components/home/Marquee';
import CategoryBand, { type BandCard } from '@/components/home/CategoryBand';
import PromoBanner from '@/components/home/PromoBanner';
import ProductSection from '@/components/home/ProductSection';
import Spotlight from '@/components/home/Spotlight';
import DiscoverCards, { type DiscoverCard } from '@/components/home/DiscoverCards';
import ReviewsBand from '@/components/home/ReviewsBand';
import FeedBand from '@/components/home/FeedBand';
import Editorial from '@/components/home/Editorial';
import StylePills from '@/components/home/StylePills';
import { feed as defaultFeed } from '@/lib/site';

/**
 * Renders the home page from its configured sections.
 *
 * ── Why one component and not eleven pages' worth of branching ─────────────
 * Because the page is now a list whose length and order are data. The switch
 * below is the one place that maps a stored `kind` to a renderer, so adding
 * a kind is a case here plus a schema there, and the page file itself stops
 * being a hardcoded sequence of JSX.
 *
 * ── Why the art direction map still lives in code ──────────────────────────
 * The catalogue models categories but not photographs of them. Until an
 * operator has chosen art for a tile, something has to fill the frame, and
 * a mapping from slug to a file that exists is better than an empty box. A
 * tile with an explicit `image` in its config overrides it.
 */

const CATEGORY_IMAGE: Record<string, string> = {
  men: '/brand/cat-hoodies.jpg',
  women: '/brand/cat-outerwear.jpg',
  accessories: '/brand/texture-fabric.jpg',
  footwear: '/catalog/short-grit.jpg',
  clothing: '/catalog/crew-ash.jpg',

  'mens-training': '/catalog/m-vest-training.jpg',
  'mens-knitwear': '/catalog/m-hoodie-slate.jpg',
  'mens-outerwear': '/catalog/m-jacket-shell.jpg',
  'mens-bottoms': '/brand/cat-bottoms.jpg',
  'mens-shirts': '/brand/cat-tees.jpg',
  'mens-footwear': '/catalog/short-grit.jpg',

  'womens-training': '/catalog/w-legging-black.jpg',
  'womens-knitwear': '/catalog/w-hoodie-oat.jpg',
  'womens-outerwear': '/catalog/w-jacket-shell.jpg',
  'womens-bottoms': '/catalog/w-pant-studio.jpg',
  'womens-dresses': '/catalog/w-tank-studio.jpg',

  watches: '/catalog/a-bottle-steel.jpg',
  bags: '/catalog/a-backpack.jpg',
  headwear: '/catalog/a-cap-black.jpg',
};
const FALLBACK_IMAGE = '/brand/texture-fabric.jpg';

const DISCOVER_IMAGE = [
  '/catalog/hoodie-onyx.jpg',
  '/catalog/jacket-night.jpg',
  '/catalog/tee-slate.jpg',
  '/catalog/pant-tactical.jpg',
];

/* ------------------------------------------------------------------ *
 *  Data each kind needs
 * ------------------------------------------------------------------ */

/**
 * Products for one grid.
 *
 * `manual` preserves the order the operator chose, which a single IN query
 * would not: Postgres returns rows in whatever order it likes, and a
 * hand-picked row of five garments arriving shuffled is not hand-picked.
 */
async function gridProducts(
  config: Extract<HomeSection, { kind: 'product_grid' }>['config']
): Promise<ProductCardData[]> {
  const { source, limit } = config;

  if (source === 'manual') {
    if (config.productSlugs.length === 0) return [];
    const found = await Promise.all(
      config.productSlugs
        .slice(0, limit)
        .map((slug) => loadShopData(parseQuery({}, { q: slug, limit: 1 })))
    );
    const picked: ProductCardData[] = [];
    found.forEach((r, i) => {
      const hit = r.products.find((p) => p.slug === config.productSlugs[i]);
      if (hit) picked.push(hit);
    });
    return picked;
  }

  const query =
    source === 'on_sale'
      ? { onSale: true, limit }
      : source === 'collection' && config.collectionSlug
        ? { collection: config.collectionSlug, limit }
        : source === 'category' && config.categorySlug
          ? { category: config.categorySlug, limit }
          : { sort: 'newest' as const, limit };

  const data = await loadShopData(parseQuery({}, query));
  return data.products.slice(0, limit);
}

/** Tiles for the category band — explicit when chosen, derived otherwise. */
async function bandCards(
  config: Extract<HomeSection, { kind: 'category_band' }>['config']
): Promise<BandCard[]> {
  const base = await loadShopData(parseQuery({}, { sort: 'newest', limit: 1 }));

  const chosen =
    config.tiles.length > 0
      ? config.tiles.map((t) => ({
          slug: t.categorySlug,
          name: t.label ?? t.categorySlug,
          image: t.image,
        }))
      : // Nothing chosen: the busiest leaf categories, which is what the
        // page did before any of this was configurable. Labelled with the
        // parent, because "Training" exists under both Men and Women.
        base.categories
          .filter((c) => c.productCount > 0)
          .flatMap((parent) =>
            (parent.children ?? [])
              .filter((child) => child.productCount > 0)
              .map((child) => ({
                slug: child.slug,
                name: `${parent.name} ${child.name}`,
                image: undefined as string | undefined,
                count: child.productCount,
              }))
          )
          .sort((a, b) => (b.count ?? 0) - (a.count ?? 0))
          .slice(0, config.autoLimit);

  if (chosen.length === 0) return [];

  // "from X" must be that category's own cheapest live product, so one
  // keyset read per tile. Quoting the store's global minimum on every card
  // would be wrong on all but one of them.
  const cheapest = await Promise.all(
    chosen.map((c) => loadShopData(parseQuery({}, { category: c.slug, sort: 'price_asc', limit: 1 })))
  );

  return chosen.map((c, i) => {
    // Price and currency are read from the SAME product; taking them from
    // different places is the mistake that let a cart add rupees to dollars.
    const p = cheapest[i]?.products[0];
    return {
      label: c.name,
      href: `/category/${c.slug}`,
      image: c.image ?? CATEGORY_IMAGE[c.slug] ?? FALLBACK_IMAGE,
      from: p?.minPrice ? money(Number(p.minPrice) / 100, p.currency) : null,
    };
  });
}

/* ------------------------------------------------------------------ *
 *  The renderer
 * ------------------------------------------------------------------ */

export default async function HomeSections({ sections }: { sections: HomeSection[] }) {
  const rendered = await Promise.all(sections.map((s) => renderSection(s)));
  return <>{rendered}</>;
}

async function renderSection(section: HomeSection) {
  const key = section.id;

  switch (section.kind) {
    case 'hero':
      return <Hero key={key} {...section.config} />;

    case 'category_band': {
      const cards = await bandCards(section.config);
      return <CategoryBand key={key} cards={cards} />;
    }

    case 'promo_banner':
      return (
        <PromoBanner
          key={key}
          note={section.config.note}
          cta={section.config.ctaLabel}
          href={section.config.ctaHref}
          image={section.config.image}
          alt={section.config.alt}
        />
      );

    case 'product_grid': {
      const products = await gridProducts(section.config);
      if (products.length === 0) return null;
      return (
        <ProductSection
          key={key}
          title={section.config.title}
          href={section.config.ctaHref}
          hrefLabel={section.config.ctaLabel}
          products={products}
          priority={section.position <= 3}
        />
      );
    }

    case 'spotlight': {
      const data = await loadShopData(
        parseQuery(
          {},
          section.config.productSlug
            ? { q: section.config.productSlug, limit: 1 }
            : { sort: 'newest', limit: 1 }
        )
      );
      const product = section.config.productSlug
        ? data.products.find((p) => p.slug === section.config.productSlug)
        : data.products[0];
      if (!product) return null;
      return (
        <Spotlight
          key={key}
          eyebrow={section.config.eyebrow ?? 'In focus'}
          title={section.config.title ?? product.title}
          href={`/product/${product.slug}`}
          image={section.config.image ?? '/brand/banner-split.jpg'}
          alt={section.config.alt}
          video={
            section.config.videoMp4
              ? {
                  mp4: section.config.videoMp4,
                  webm: section.config.videoWebm ?? section.config.videoMp4,
                  poster: section.config.videoPoster ?? '',
                }
              : undefined
          }
        />
      );
    }

    case 'discover': {
      const data = await loadShopData(parseQuery({}, { sort: 'newest', limit: 1 }));
      const live = data.collections.filter((c) => c.productCount > 0);
      const cards: DiscoverCard[] =
        section.config.cards.length > 0
          ? section.config.cards.map((c, i) => ({
              label: c.label ?? live.find((l) => l.slug === c.collectionSlug)?.title ?? c.collectionSlug,
              href: `/collections/${c.collectionSlug}`,
              image: c.image ?? DISCOVER_IMAGE[i % DISCOVER_IMAGE.length],
            }))
          : live.slice(0, section.config.autoLimit).map((c, i) => ({
              label: c.title,
              href: `/collections/${c.slug}`,
              image: DISCOVER_IMAGE[i % DISCOVER_IMAGE.length],
            }));
      if (cards.length === 0) return null;
      return <DiscoverCards key={key} title={section.config.title} cards={cards} />;
    }

    case 'reviews':
      return <ReviewsBand key={key} title={section.config.title} />;

    case 'feed':
      return (
        <FeedBand
          key={key}
          title={section.config.title}
          images={section.config.images.length > 0 ? section.config.images : defaultFeed}
        />
      );

    case 'editorial':
      return <Editorial key={key} {...section.config} />;

    case 'style_pills': {
      const data = await loadShopData(parseQuery({}, { sort: 'newest', limit: 1 }));
      return (
        <StylePills key={key} title={section.config.title} collections={data.collections} />
      );
    }

    case 'marquee':
      return <Marquee key={key} items={section.config.items} />;
  }
}
