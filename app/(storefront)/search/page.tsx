import type { Metadata } from 'next';
import Link from 'next/link';
import { loadSearchData, parseQuery, type RawSearchParams } from '@/modules/catalog/page-data';
import ShopView from '@/components/shop/ShopView';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Search',
  // Search result pages are per-visitor and thin; keeping them out of the
  // index avoids a long tail of near-duplicate pages.
  robots: { index: false, follow: true },
};

export default async function SearchPage({
  searchParams,
}: {
  searchParams: Promise<RawSearchParams>;
}) {
  const raw = await searchParams;
  const term = typeof raw.q === 'string' ? raw.q.trim() : '';

  if (!term) {
    return (
      <div className="shell py-24 text-center lg:py-32">
        <h1 className="font-display text-d-sm font-bold uppercase text-ink-bright">Search</h1>
        <p className="mx-auto mt-4 max-w-sm font-sans text-[14px] text-ink-dim">
          Type a piece, a fabric or a fit into the search bar at the top of the page.
        </p>
        <Link href="/shop" className="btn-primary btn-sm mt-8">
          Browse everything
        </Link>
      </div>
    );
  }

  const data = await loadSearchData(parseQuery(raw, { q: term, sort: 'relevance' }));

  return (
    <ShopView
      eyebrow={`${data.products.length} result${data.products.length === 1 ? '' : 's'}`}
      title={`“${term}”`}
      products={data.products}
      categories={data.categories}
      collections={data.collections}
      total={data.total}
      stock={data.stock}
      priceBounds={data.priceBounds}
      bundle={data.bundle}
      nextCursor={data.nextCursor}
    />
  );
}
