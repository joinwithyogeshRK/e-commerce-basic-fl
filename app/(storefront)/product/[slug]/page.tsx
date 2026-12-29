import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getProductBySlug, listRelatedProducts } from '@/modules/catalog/repository';
import { toSelectableVariants } from '@/modules/catalog/variant-options';
import ProductDetail from '@/components/product/ProductDetail';
import ProductSection from '@/components/home/ProductSection';
import Editorial from '@/components/home/Editorial';
import ProductReviews from '@/components/product/ProductReviews';
import { site } from '@/lib/site';

export const dynamic = 'force-dynamic';

type Params = { slug: string };

export async function generateMetadata({
  params,
}: {
  params: Promise<Params>;
}): Promise<Metadata> {
  const { slug } = await params;
  const product = await getProductBySlug(slug);
  if (!product) return { title: 'Not found' };

  return {
    title: product.seoTitle ?? product.title,
    description: product.seoDescription ?? product.shortDescription ?? site.description,
    openGraph: {
      title: product.title,
      description: product.shortDescription ?? site.description,
      images: product.images[0] ? [{ url: product.images[0].url }] : undefined,
    },
  };
}

export default async function ProductPage({ params }: { params: Promise<Params> }) {
  const { slug } = await params;
  const product = await getProductBySlug(slug);
  if (!product) notFound();

  const related = await listRelatedProducts(product.id, 5);

  // One mapper, shared with the integration tests, so the page and the
  // suite agree on how a numeric column becomes minor units.
  const variants = toSelectableVariants(product);

  const primaryCategory = product.categories.find((c) => c.isPrimary) ?? product.categories[0];

  const breadcrumbs = [
    { label: 'Shop', href: '/shop' },
    ...(primaryCategory
      ? [{ label: primaryCategory.name, href: `/category/${primaryCategory.slug}` }]
      : []),
  ];

  // Product attributes become the "Details" table. Nothing is synthesised:
  // an unmapped product simply has no table.
  const specifications = product.attributes.map((a) => ({
    label: a.label,
    value: a.value,
  }));

  /**
   * JSON-LD. `offers.availability` is omitted deliberately — the catalogue
   * read does not resolve live stock, and claiming `InStock` here when the
   * cart might refuse the line is exactly the kind of thing that gets a
   * merchant feed suspended.
   */
  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: product.title,
    description: product.shortDescription ?? undefined,
    sku: product.variants[0]?.sku,
    image: product.images.map((i) => i.url),
    brand: { '@type': 'Brand', name: site.name },
    offers: {
      '@type': 'AggregateOffer',
      priceCurrency: product.currency,
      lowPrice: product.minPrice,
      highPrice: product.maxPrice,
      offerCount: product.variants.filter((v) => v.isActive).length,
    },
  };

  return (
    <>
      <script
        type="application/ld+json"
        // Server-rendered from our own catalogue, not user input.
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
      />

      <ProductDetail
        product={{
          id: product.id,
          slug: product.slug,
          title: product.title,
          shortDescription: product.shortDescription,
          description: product.description,
          productType: product.productType,
          rating:
            product.ratingCount > 0 && product.ratingAverageBps !== null
              ? { average: product.ratingAverageBps / 10000, count: product.ratingCount }
              : null,
        }}
        images={product.images.map((i) => ({ id: i.id, url: i.url, alt: i.alt }))}
        variants={variants}
        breadcrumbs={breadcrumbs}
        specifications={specifications}
      />

      {/* The brand band. Reused rather than rewritten — it already refuses
          the reference's "worn by 100,000+", which is a fact about their
          business and not ours. */}
      <Editorial
        headline="Room to move. Space to be."
        body="Relaxed through the shoulder, clean at the hem, cut so the garment moves before you have to think about it. Every piece is made in a short run and checked by hand before it ships."
      />

      <div className="border-t border-line">
        <ProductSection eyebrow="Recommended" title="You may also like" products={related} />
      </div>

      <ProductReviews productId={product.id} productTitle={product.title} />
    </>
  );
}
