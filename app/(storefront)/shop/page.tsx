import type { Metadata } from 'next';
import { loadShopData, parseQuery, type RawSearchParams } from '@/modules/catalog/page-data';
import ShopView from '@/components/shop/ShopView';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Shop all',
  description: 'Every piece in the store.',
};

export default async function ShopPage({
  searchParams,
}: {
  searchParams: Promise<RawSearchParams>;
}) {
  const raw = await searchParams;
  const data = await loadShopData(parseQuery(raw));

  return (
    <ShopView
      eyebrow="Shop"
      title={titleFor(raw)}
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

/** The heading reflects what the URL actually asked for, so a shared sale
 *  link does not land on a page headed "Shop all". */
function titleFor(raw: RawSearchParams): string {
  if (raw.onSale === '1') return 'On sale';
  if (raw.sort === 'newest' && Object.keys(raw).length === 1) return 'New arrivals';
  return 'Everything';
}
