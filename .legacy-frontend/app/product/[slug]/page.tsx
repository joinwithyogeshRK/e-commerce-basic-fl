import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import ProductDetailView from '@/components/shop/ProductDetailView';
import {
  getCategoryAncestors,
  getProductBySlug,
  listRelatedProducts,
} from '@/modules/catalog/repository';
import { adaptCard, adaptDetail, toSelectableVariants } from '@/modules/catalog/view-adapter';
import { absoluteUrl, breadcrumbJsonLd, JsonLd, productJsonLd } from '@/modules/catalog/seo';

type Props = { params: Promise<{ slug: string }> };

/**
 * Product detail.
 *
 * `getProductBySlug` is called without `includeUnpublished`, so a draft or
 * archived product 404s here exactly as it would for an unknown slug — the
 * page cannot be used to confirm that an unreleased product exists.
 */
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const product = await getProductBySlug(slug);
  if (!product) return { title: 'Product not found', robots: { index: false } };

  const title = product.seoTitle ?? product.title;
  const description = product.seoDescription ?? product.shortDescription ?? undefined;
  const image = product.images.find((i) => i.isPrimary)?.url ?? product.images[0]?.url;

  return {
    title,
    description,
    alternates: { canonical: `/product/${product.slug}` },
    openGraph: {
      type: 'website',
      title,
      description,
      url: absoluteUrl(`/product/${product.slug}`),
      images: image ? [absoluteUrl(image)] : undefined,
    },
    twitter: {
      card: 'summary_large_image',
      title,
      description,
      images: image ? [absoluteUrl(image)] : undefined,
    },
  };
}

export default async function ProductPage({ params }: Props) {
  const { slug } = await params;
  const product = await getProductBySlug(slug);
  if (!product) notFound();

  const primaryCategory = product.categories.find((c) => c.isPrimary) ?? product.categories[0];

  const [related, ancestors] = await Promise.all([
    listRelatedProducts(product.id, 4),
    primaryCategory ? getCategoryAncestors(primaryCategory.path) : Promise.resolve([]),
  ]);

  const view = adaptDetail(product);

  const breadcrumbs = [
    ...ancestors.map((a) => ({ name: a.name, slug: a.slug })),
    ...(primaryCategory ? [{ name: primaryCategory.name, slug: primaryCategory.slug }] : []),
  ];

  return (
    <>
      <JsonLd data={productJsonLd(product)} />
      <JsonLd
        data={breadcrumbJsonLd([
          { name: 'Shop', url: '/shop' },
          ...breadcrumbs.map((b) => ({ name: b.name, url: `/category/${b.slug}` })),
          { name: product.title, url: `/product/${product.slug}` },
        ])}
      />
      <ProductDetailView
        product={view}
        variants={toSelectableVariants(product)}
        related={related.map(adaptCard)}
        currency={product.currency}
        breadcrumbs={breadcrumbs}
      />
    </>
  );
}
