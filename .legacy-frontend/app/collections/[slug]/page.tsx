import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import ShopView from '@/components/shop/ShopView';
import { getCollectionBySlug } from '@/modules/catalog/repository';
import { loadShopData, parseQuery, type RawSearchParams } from '@/modules/catalog/page-data';

type Props = {
  params: Promise<{ slug: string }>;
  searchParams: Promise<RawSearchParams>;
};

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const collection = await getCollectionBySlug(slug);
  if (!collection) return { title: 'Collection not found', robots: { index: false } };

  return {
    title: collection.seoTitle ?? collection.title,
    description: collection.seoDescription ?? collection.description ?? undefined,
    alternates: { canonical: `/collections/${collection.slug}` },
    openGraph: {
      title: collection.seoTitle ?? collection.title,
      description: collection.seoDescription ?? collection.description ?? undefined,
      images: collection.heroImageUrl ? [collection.heroImageUrl] : undefined,
      type: 'website',
    },
  };
}

export default async function CollectionPage({ params, searchParams }: Props) {
  const { slug } = await params;
  const collection = await getCollectionBySlug(slug);
  if (!collection) notFound();

  const query = parseQuery(await searchParams, { collection: slug });
  const data = await loadShopData(query);

  return (
    <ShopView
      {...data}
      eyebrow="Collection"
      heading={collection.title}
      lockedFilter="collection"
      emptyMessage={`Nothing in ${collection.title} matches those filters yet.`}
    />
  );
}
