import type { Metadata } from 'next';
import ShopView from '@/components/shop/ShopView';
import { loadSearchData, parseQuery, type RawSearchParams } from '@/modules/catalog/page-data';

export const metadata: Metadata = {
  title: 'Search',
  // A search results page has no stable content, so it must not be indexed:
  // crawlers would otherwise index an unbounded set of near-duplicate pages.
  robots: { index: false, follow: true },
};

export default async function SearchPage({
  searchParams,
}: {
  searchParams: Promise<RawSearchParams>;
}) {
  const query = parseQuery(await searchParams);
  const data = await loadSearchData(query);

  const heading = query.q ? `Results for “${query.q}”` : 'Search';

  return (
    <ShopView
      {...data}
      eyebrow={data.strategy === 'fuzzy' ? 'Showing closest matches' : 'Search'}
      heading={heading}
      emptyMessage={
        query.q
          ? `Nothing matched “${query.q}”. Try a shorter term, or browse the shop.`
          : 'Type a search term to begin.'
      }
    />
  );
}
