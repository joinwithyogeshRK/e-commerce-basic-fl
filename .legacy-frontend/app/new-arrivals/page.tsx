import type { Metadata } from 'next';
import ShopView from '@/components/shop/ShopView';
import { loadShopData, parseQuery, type RawSearchParams } from '@/modules/catalog/page-data';

export const metadata: Metadata = {
  title: 'New arrivals',
  description: 'The latest Atlas & Oak pieces, newest first.',
  alternates: { canonical: '/new-arrivals' },
};

/** Newest first. The sort is fixed, so a `sort` in the URL cannot override it. */
export default async function NewArrivalsPage({
  searchParams,
}: {
  searchParams: Promise<RawSearchParams>;
}) {
  const query = parseQuery(await searchParams, { sort: 'newest' });
  const data = await loadShopData(query);

  return (
    <ShopView
      {...data}
      eyebrow="Just in"
      heading="New arrivals"
      emptyMessage="Nothing new just yet. Browse the full shop in the meantime."
    />
  );
}
