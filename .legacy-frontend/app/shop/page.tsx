import type { Metadata } from 'next';
import ShopView from '@/components/shop/ShopView';
import { loadShopData, parseQuery, type RawSearchParams } from '@/modules/catalog/page-data';

export const metadata: Metadata = {
  title: 'Shop',
  description: 'Every Atlas & Oak piece — knitwear, shirting, outerwear, footwear and accessories.',
  alternates: { canonical: '/shop' },
};

/**
 * The shop index.
 *
 * A server component: the catalogue query runs in Postgres and only the
 * current page of products is serialised to the browser. Nothing here is
 * cached, because the filter combination is part of the URL and a cache keyed
 * on every combination would be mostly single-use entries.
 */
export default async function ShopPage({
  searchParams,
}: {
  searchParams: Promise<RawSearchParams>;
}) {
  const query = parseQuery(await searchParams);
  const data = await loadShopData(query);

  return (
    <ShopView
      {...data}
      eyebrow="Shop"
      heading={query.q ? `Results for “${query.q}”` : 'Everything'}
    />
  );
}
