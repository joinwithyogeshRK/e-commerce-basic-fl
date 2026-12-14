import type { Metadata } from 'next';
import ShopView from '@/components/shop/ShopView';
import { loadShopData, parseQuery, type RawSearchParams } from '@/modules/catalog/page-data';

export const metadata: Metadata = {
  title: 'Sale',
  description: 'Atlas & Oak pieces currently below their original price.',
  alternates: { canonical: '/sale' },
};

/**
 * Discounted pieces only.
 *
 * `onSale` is forced on, so the page cannot be made to show full-price stock
 * by editing the query string.
 */
export default async function SalePage({
  searchParams,
}: {
  searchParams: Promise<RawSearchParams>;
}) {
  const query = parseQuery(await searchParams, { onSale: true });
  const data = await loadShopData(query);

  return (
    <ShopView
      {...data}
      eyebrow="Sale"
      heading="On sale"
      emptyMessage="Nothing is reduced right now. Browse the full shop instead."
    />
  );
}
