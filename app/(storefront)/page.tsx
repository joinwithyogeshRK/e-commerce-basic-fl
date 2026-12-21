import type { Metadata } from 'next';
import { loadShopData, parseQuery } from '@/modules/catalog/page-data';
import { money } from '@/lib/format';
import { site } from '@/lib/site';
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

export const metadata: Metadata = {
  // `absolute` opts out of the root layout's `%s · ATLASCO` template, which
  // was appending the brand to a string that already began with it:
  // "ATLASCO — Performance apparel… · ATLASCO".
  title: { absolute: `${site.name} — ${site.description}` },
};

export const dynamic = 'force-dynamic';

/**
 * Imagery for the two category bands.
 *
 * The catalogue models categories but not their art direction, so the mapping
 * lives here rather than being written into the database. Anything unmapped
 * falls back to a fabric still instead of rendering an empty frame.
 */
/**
 * Art for a category tile, by slug.
 *
 * The leaves are mapped as well as the departments, because the band is
 * built from leaves — without them every tile would fall through to the same
 * fallback and the strip would be five copies of one photograph, which looks
 * more broken than an empty section does.
 */
const CATEGORY_IMAGE: Record<string, string> = {
  men: '/brand/cat-hoodies.jpg',
  women: '/brand/cat-outerwear.jpg',
  accessories: '/brand/texture-fabric.jpg',
  footwear: '/catalog/short-grit.jpg',
  clothing: '/catalog/crew-ash.jpg',

  'mens-training': '/brand/cat-compression.jpg',
  'mens-knitwear': '/brand/cat-hoodies.jpg',
  'mens-outerwear': '/brand/cat-outerwear.jpg',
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

/** Collection art. Apparel on people, not physique shots — the point of the
 *  band is the clothes. */
const DISCOVER_IMAGE = [
  '/catalog/hoodie-onyx.jpg',
  '/catalog/jacket-night.jpg',
  '/catalog/tee-slate.jpg',
  '/catalog/pant-tactical.jpg',
];

export default async function HomePage() {
  const [newest, sale] = await Promise.all([
    loadShopData(parseQuery({}, { sort: 'newest', limit: 10 })),
    loadShopData(parseQuery({}, { onSale: true, limit: 5 })),
  ]);

  /**
   * "from X" on a category card has to be that category's cheapest live
   * product, so it is one keyset read per live category — ordered by price
   * ascending, limit 1. Doing it any cheaper would mean quoting the store's
   * global minimum on every card, which is wrong on all but one of them.
   */
  /**
   * The band wants product types, not departments.
   *
   * The top level of this tree is Men / Women / Accessories, which makes the
   * strip read as three wide doors rather than the row of narrow "what is it"
   * tiles the design calls for. The leaves are the product types — Training,
   * Knitwear, Outerwear — so the band is built from those, labelled with
   * their parent because "Training" appears under both Men and Women and an
   * unqualified tile would be ambiguous and, worse, duplicated.
   *
   * Falls back to the top level when nothing is nested, so a flat catalogue
   * still renders a band rather than an empty section.
   */
  const leafCategories = newest.categories
    .filter((c) => c.productCount > 0)
    .flatMap((parent) =>
      (parent.children ?? [])
        .filter((child) => child.productCount > 0)
        .map((child) => ({
          ...child,
          name: `${parent.name} ${child.name}`,
        }))
    );

  const liveCategories = (
    leafCategories.length > 0 ? leafCategories : newest.categories.filter((c) => c.productCount > 0)
  )
    .sort((a, b) => b.productCount - a.productCount)
    .slice(0, 5);

  const cheapest = await Promise.all(
    liveCategories.map((c) =>
      loadShopData(parseQuery({}, { category: c.slug, sort: 'price_asc', limit: 1 }))
    )
  );

  const bandCards: BandCard[] = liveCategories.map((c, i) => {
    // Price and currency are read from the SAME product. They used to be
    // taken from different places — the amount from `products[0]`, the label
    // from a listing-level field — which is the same mistake that let a cart
    // add rupees to dollars.
    const cheapestProduct = cheapest[i]?.products[0];
    return {
      label: c.name,
      href: `/category/${c.slug}`,
      image: CATEGORY_IMAGE[c.slug] ?? FALLBACK_IMAGE,
      from: cheapestProduct?.minPrice
        ? money(Number(cheapestProduct.minPrice) / 100, cheapestProduct.currency)
        : null,
    };
  });

  // "Discover" mirrors the collections that actually exist, falling back to
  // categories when nothing has been curated yet.
  const discoverSource = newest.collections.filter((c) => c.productCount > 0);
  const discover: DiscoverCard[] = (
    discoverSource.length > 0
      ? discoverSource.map((c, i) => ({
          label: c.title,
          href: `/collections/${c.slug}`,
          image: DISCOVER_IMAGE[i % DISCOVER_IMAGE.length],
        }))
      : bandCards.slice(0, 4).map((c, i) => ({
          label: c.label,
          href: c.href,
          image: DISCOVER_IMAGE[i % DISCOVER_IMAGE.length],
        }))
  ).slice(0, 4);

  const feature = newest.products[0];

  return (
    <>
      <Hero />

      <CategoryBand cards={bandCards} />

      <PromoBanner
        note="Short runs, cut and finished properly. When a colour is gone, it is gone."
        cta="See what is new"
        href="/shop?sort=newest"
        image="/brand/training-floor.jpg"
        alt="Six people on a weights floor, all wearing pieces from the range"
      />

      <ProductSection
        title="New arrival"
        href="/shop?sort=newest"
        hrefLabel="See all new in"
        products={newest.products.slice(0, 5)}
        priority
      />

      {feature && (
        <Spotlight
          eyebrow="In focus"
          title={feature.title}
          href={`/product/${feature.slug}`}
          image="/brand/banner-split.jpg"
          alt=""
          video={{
            mp4: '/video/spotlight.mp4',
            webm: '/video/spotlight.webm',
            poster: '/video/spotlight-poster.jpg',
          }}
        />
      )}

      <DiscoverCards title="Discover the latest" cards={discover} />

      <ReviewsBand title="Words on the street" />

      <ProductSection
        title="On sale"
        href="/shop?onSale=1"
        hrefLabel="All reductions"
        products={sale.products}
      />

      <FeedBand title="On the feed" />

      <Editorial />

      <StylePills collections={newest.collections} />

      <Marquee
        items={['Short runs', 'Checked by hand', 'Built to be worn hard', 'Made to last']}
      />
    </>
  );
}
