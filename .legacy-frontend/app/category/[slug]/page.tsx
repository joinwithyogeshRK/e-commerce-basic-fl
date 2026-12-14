import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import Link from 'next/link';
import ShopView from '@/components/shop/ShopView';
import { getCategoryAncestors, getCategoryBySlug } from '@/modules/catalog/repository';
import { loadShopData, parseQuery, type RawSearchParams } from '@/modules/catalog/page-data';
import { breadcrumbJsonLd, JsonLd } from '@/modules/catalog/seo';

type Props = {
  params: Promise<{ slug: string }>;
  searchParams: Promise<RawSearchParams>;
};

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const category = await getCategoryBySlug(slug);
  if (!category) return { title: 'Category not found', robots: { index: false } };

  return {
    title: category.seoTitle ?? category.name,
    description: category.seoDescription ?? category.description ?? undefined,
    // Canonical points at the unfiltered category: filtered permutations are
    // the same products in a different order, and indexing each one splits
    // ranking across near-duplicates.
    alternates: { canonical: `/category/${category.slug}` },
    openGraph: {
      title: category.seoTitle ?? category.name,
      description: category.seoDescription ?? category.description ?? undefined,
      images: category.imageUrl ? [category.imageUrl] : undefined,
      type: 'website',
    },
  };
}

export default async function CategoryPage({ params, searchParams }: Props) {
  const { slug } = await params;
  const category = await getCategoryBySlug(slug);
  if (!category) notFound();

  // The path segment wins: a `category` in the query string cannot redirect
  // this page to a different category's products.
  const query = parseQuery(await searchParams, { category: slug });
  const [data, ancestors] = await Promise.all([
    loadShopData(query),
    getCategoryAncestors(category.path),
  ]);

  return (
    <>
      <JsonLd
        data={breadcrumbJsonLd([
          ...ancestors.map((a) => ({ name: a.name, url: `/category/${a.slug}` })),
          { name: category.name, url: `/category/${category.slug}` },
        ])}
      />

      {ancestors.length > 0 && (
        <nav aria-label="Breadcrumb" className="shell pt-8">
          <ol className="flex flex-wrap items-center gap-1.5 text-[12px] text-ink-muted">
            {ancestors.map((a) => (
              <li key={a.slug} className="flex items-center gap-1.5">
                <Link href={`/category/${a.slug}`} className="hover:text-ink hover:underline">
                  {a.name}
                </Link>
                <span aria-hidden>/</span>
              </li>
            ))}
            <li className="text-ink">{category.name}</li>
          </ol>
        </nav>
      )}

      <ShopView
        {...data}
        eyebrow="Category"
        heading={category.name}
        lockedFilter="category"
        emptyMessage={`Nothing in ${category.name} matches those filters yet.`}
      />
    </>
  );
}
