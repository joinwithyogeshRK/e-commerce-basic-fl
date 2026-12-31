import { money } from '@/lib/format';
import { cachedCollections, parseQuery } from '@/modules/catalog/page-data';
import {
  cheapestInCategory,
  listProductCardsBySlugs,
  listProducts,
} from '@/modules/catalog/repository';
import { cachedCategoryTree } from '@/modules/catalog/page-data';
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
  footwear: '/api/v1/media/catalogue/4c0215f9450b14c357e848d459a26c9e.jpg',
  clothing: '/api/v1/media/catalogue/4955058c3686cd122c37ff0c6362c842.jpg',

  'mens-training': '/api/v1/media/catalogue/74e86184bab03317f932823729fd8d13.jpg',
  'mens-knitwear': '/api/v1/media/catalogue/9f188aa8ee0edc2e9d4dbc9a694df603.jpg',
  'mens-outerwear': '/api/v1/media/catalogue/c16f655e0cbb1d725b39c66c35d9df3a.jpg',
  'mens-bottoms': '/brand/cat-bottoms.jpg',
  'mens-shirts': '/brand/cat-tees.jpg',
  'mens-footwear': '/api/v1/media/catalogue/4c0215f9450b14c357e848d459a26c9e.jpg',

  'womens-training': '/api/v1/media/catalogue/7d581fdb22fafb841932ca268d674d87.jpg',
  'womens-knitwear': '/api/v1/media/catalogue/23c4924f4fc360c874b0d6b130289719.jpg',
  'womens-outerwear': '/api/v1/media/catalogue/75f5e2da0bd8257fb90a18e985120783.jpg',
  'womens-bottoms': '/api/v1/media/catalogue/dc9231e700fa8585d14e147bfd333e4d.jpg',
  'womens-dresses': '/api/v1/media/catalogue/dd68a2a52ce65f850b7d81b42e9b4ce1.jpg',

  watches: '/api/v1/media/catalogue/cb3f767f143b1e95ad1441b1fd004545.jpg',
  bags: '/api/v1/media/catalogue/436fe96e40aaa4aef5f8a4928ee023a6.jpg',
  headwear: '/api/v1/media/catalogue/aa8d03150c490c7df69bd43e50f23ea2.jpg',
};
const FALLBACK_IMAGE = '/brand/texture-fabric.jpg';

const DISCOVER_IMAGE = [
  '/api/v1/media/catalogue/bd4480d6783d31a8a1e350c49d0cd43a.jpg',
  '/api/v1/media/catalogue/cb3de24a7dc3dfdbacdcc6d041b184ba.jpg',
  '/api/v1/media/catalogue/8ddcfd518a978873ce3b5abe3043da5f.jpg',
  '/api/v1/media/catalogue/d44819a7304c31b12cd8bc77f747259b.jpg',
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
    // An exact lookup, not a search. Searching for "field-oversized-hoodie"
    // does not find the product titled "Field Oversized Hoodie", so the
    // first version of this rendered every hand-picked row empty.
    return listProductCardsBySlugs(config.productSlugs.slice(0, limit));
  }

  const query =
    source === 'on_sale'
      ? { onSale: true, limit }
      : source === 'collection' && config.collectionSlug
        ? { collection: config.collectionSlug, limit }
        : source === 'category' && config.categorySlug
          ? { category: config.categorySlug, limit }
          : { sort: 'newest' as const, limit };

  // The listing only. A product grid needs products; `loadShopData` would
  // also run six facet counts, the collection list and the bundle offer for
  // a filter rail this section does not have.
  const { items } = await listProducts(parseQuery({}, query));
  return items.slice(0, limit);
}

/** Tiles for the category band — explicit when chosen, derived otherwise. */
async function bandCards(
  config: Extract<HomeSection, { kind: 'category_band' }>['config']
): Promise<BandCard[]> {
  // The cached tree, not the page loader. This needs categories and nothing
  // else; `loadShopData` would also run the listing, six facet counts, the
  // collection list and the bundle offer.
  const base = { categories: await cachedCategoryTree() };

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

  /**
   * "from X" is that category's own cheapest live product.
   *
   * One narrow query per tile, not one `loadShopData` per tile — that
   * loader also runs six facet counts, the collection list and the bundle
   * offer, so five tiles cost about fifty round trips to read five numbers.
   */
  const cheapest = await Promise.all(chosen.map((c) => cheapestInCategory(c.slug)));

  return chosen.map((c, i) => {
    // Price and currency come from the SAME row; taking them from different
    // places is the mistake that let a cart add rupees to dollars.
    const p = cheapest[i];
    return {
      label: c.name,
      href: `/category/${c.slug}`,
      image: c.image ?? CATEGORY_IMAGE[c.slug] ?? FALLBACK_IMAGE,
      from: p ? money(Number(p.minPrice) / 100, p.currency) : null,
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
      // Same reasoning as the hand-picked grid: a pinned slug is an exact
      // key, and resolving it through search finds nothing.
      const product = section.config.productSlug
        ? (await listProductCardsBySlugs([section.config.productSlug]))[0]
        : (await listProducts(parseQuery({}, { sort: 'newest', limit: 1 }))).items[0];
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
      // Collections only, from the cached reader.
      const live = (await cachedCollections()).filter((c) => c.productCount > 0);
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
      return (
        <StylePills
          key={key}
          title={section.config.title}
          collections={await cachedCollections()}
        />
      );
    }

    case 'marquee':
      return <Marquee key={key} items={section.config.items} />;
  }
}
