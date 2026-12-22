import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getCategoryBySlug } from '@/modules/catalog/repository';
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
  const category = await getCategoryBySlug(slug);
  if (!category) return { title: 'Not found' };
  return {
    title: category.name,
    description: category.description ?? `Shop ${category.name} at ATLASCO.`,
  };
}

export default async function CategoryPage({
  params,
  searchParams,
}: {
  params: Promise<Params>;
  searchParams: Promise<RawSearchParams>;
}) {
  const [{ slug }, raw] = await Promise.all([params, searchParams]);

  const category = await getCategoryBySlug(slug);
  // A slug that is not a category is a 404, not an empty listing — the latter
  // would quietly show "0 pieces" for a typo'd URL.
  if (!category) notFound();

  // The route pins the category; a query param cannot override it.
  const data = await loadShopData(parseQuery(raw, { category: slug }));

  return (
    <ShopView
      eyebrow="Category"
      title={category.name}
      description={category.description}
      products={data.products}
      categories={data.categories}
      collections={data.collections}
      total={data.total}
      stock={data.stock}
      priceBounds={data.priceBounds}
      bundle={data.bundle}
      nextCursor={data.nextCursor}
      lockedFilter="category"
    />
  );
}
