import type { Metadata } from 'next';
import { loadShopData, parseQuery } from '@/modules/catalog/page-data';
import { site } from '@/lib/site';
import Hero from '@/components/home/Hero';
import Marquee from '@/components/home/Marquee';
import ProductSection from '@/components/home/ProductSection';
import CategoryTiles, { type Tile } from '@/components/home/CategoryTiles';
import Editorial from '@/components/home/Editorial';
import StylePills from '@/components/home/StylePills';

export const metadata: Metadata = {
  title: `${site.name} — ${site.description}`,
};

/** Always fresh: stock, price and publication state all move underneath this
 *  page, and a cached home page that shows a withdrawn product is worse than
 *  a slightly slower one. */
export const dynamic = 'force-dynamic';

/**
 * Category imagery.
 *
 * The catalogue models categories but not their hero shots, so the mapping
 * lives here rather than being faked into the database. An unmapped category
 * falls back to a neutral fabric still instead of rendering a broken tile.
 */
const CATEGORY_IMAGE: Record<string, string> = {
  men: '/hero/models/model-male.webp',
  women: '/hero/models/model-female.webp',
  accessories: '/hero/accessories/watch-silver-chronograph.webp',
  footwear: '/hero/sneakers/sneaker-black-white.webp',
  clothing: '/products/rack.png',
};
const FALLBACK_IMAGE = '/hero/fabric/fabric-black.webp';

export default async function HomePage() {
  // Two reads, in parallel: the newest pieces, and everything on sale.
  const [newest, sale] = await Promise.all([
    loadShopData(parseQuery({}, { sort: 'newest', limit: 10 })),
    loadShopData(parseQuery({}, { onSale: true, limit: 5 })),
  ]);

  const tiles: Tile[] = newest.categories.map((c) => ({
    slug: c.slug,
    name: c.name,
    productCount: c.productCount,
    image: CATEGORY_IMAGE[c.slug] ?? FALLBACK_IMAGE,
  }));

  return (
    <>
      <Hero />

      <Marquee
        items={[
          'Short runs',
          'Checked by hand',
          'Built to be worn hard',
          'Free exchanges on size',
        ]}
      />

      <ProductSection
        eyebrow="Just landed"
        title="New arrivals"
        href="/shop?sort=newest"
        hrefLabel="See all new in"
        products={newest.products.slice(0, 5)}
        priority
      />

      <CategoryTiles tiles={tiles} />

      <Editorial />

      <ProductSection
        eyebrow="Reduced"
        title="On sale"
        href="/shop?onSale=1"
        hrefLabel="All reductions"
        products={sale.products}
      />

      <StylePills collections={newest.collections} />
    </>
  );
}
