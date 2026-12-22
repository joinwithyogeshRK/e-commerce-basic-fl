import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getCollectionBySlug } from '@/modules/catalog/repository';
import { loadShopData, parseQuery, type RawSearchParams } from '@/modules/catalog/page-data';
import ShopView from '@/components/shop/ShopView';

export const dynamic = 'force-dynamic';

type Params = { slug: string };

export async function generateMetadata({
  params,
}: {
  params: Promise<Params>;
}): Promise<Metadata> {
  const { slug } = await params;
  const collection = await getCollectionBySlug(slug);
  if (!collection) return { title: 'Not found' };
  return {
    title: collection.title,
    description: collection.description ?? `Shop the ${collection.title} collection.`,
  };
}

export default async function CollectionPage({
  params,
  searchParams,
}: {
  params: Promise<Params>;
  searchParams: Promise<RawSearchParams>;
}) {
  const [{ slug }, raw] = await Promise.all([params, searchParams]);

  const collection = await getCollectionBySlug(slug);
  if (!collection) notFound();

  const data = await loadShopData(parseQuery(raw, { collection: slug }));

  return (
    <ShopView
      eyebrow="Collection"
      title={collection.title}
      description={collection.description}
      products={data.products}
      categories={data.categories}
      collections={data.collections}
      total={data.total}
      stock={data.stock}
      priceBounds={data.priceBounds}
      bundle={data.bundle}
      nextCursor={data.nextCursor}
      lockedFilter="collection"
    />
  );
}
