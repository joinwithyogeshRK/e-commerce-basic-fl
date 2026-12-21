'use client';

import { useState } from 'react';
import Link from 'next/link';
import { ChevronRight } from 'lucide-react';
import type { SelectableVariant } from '@/modules/catalog/variant-options';
import ProductGallery, { type GalleryImage } from '@/components/product/ProductGallery';
import BuyBox from '@/components/product/BuyBox';
import Accordion from '@/components/product/Accordion';
import Stars from '@/components/shop/Stars';
import { features } from '@/lib/site';

export type ProductDetailProps = {
  product: {
    id: string;
    slug: string;
    title: string;
    shortDescription: string | null;
    description: string | null;
    productType: string;
    rating: { average: number; count: number } | null;
  };
  images: GalleryImage[];
  variants: SelectableVariant[];
  breadcrumbs: { label: string; href: string }[];
  specifications: { label: string; value: string }[];
};

/**
 * Product detail: gallery left, decision column right.
 *
 * The two halves are coupled in one direction only — picking a variant can
 * move the gallery, because a colour choice should change the picture.
 */
export default function ProductDetail({
  product,
  images,
  variants,
  breadcrumbs,
  specifications,
}: ProductDetailProps) {
  const [imageIndex, setImageIndex] = useState<number | undefined>(undefined);

  function onVariantChange(variant: SelectableVariant | null) {
    if (!variant?.imageUrl) return;
    const i = images.findIndex((img) => img.url === variant.imageUrl);
    if (i >= 0) setImageIndex(i);
  }

  return (
    <article>
      <nav aria-label="Breadcrumb" className="border-b border-line bg-black">
        <ol className="shell flex items-center gap-1.5 overflow-x-auto py-4 text-[12px]">
          {breadcrumbs.map((c, i) => (
            <li key={c.href} className="flex shrink-0 items-center gap-1.5">
              {i > 0 && <ChevronRight size={13} className="text-ink-faint" aria-hidden />}
              <Link
                href={c.href}
                className="whitespace-nowrap font-sans text-ink-dim transition-colors hover:text-ink-bright"
              >
                {c.label}
              </Link>
            </li>
          ))}
          <li className="flex shrink-0 items-center gap-1.5">
            <ChevronRight size={13} className="text-ink-faint" aria-hidden />
            <span className="whitespace-nowrap font-sans text-ink-bright">{product.title}</span>
          </li>
        </ol>
      </nav>

      <div className="shell grid gap-10 py-10 lg:grid-cols-2 lg:gap-16 lg:py-14">
        <div className="lg:sticky lg:top-28 lg:self-start">
          <ProductGallery images={images} title={product.title} activeIndex={imageIndex} />
        </div>

        <div>
          <p className="eyebrow mb-3">{product.productType}</p>
          <h1 className="font-display text-[32px] font-bold uppercase leading-[1.05] text-ink-bright sm:text-[42px]">
            {product.title}
          </h1>

          {/* Reviews appear only when the catalogue holds real ones. */}
          {features.reviews && product.rating && product.rating.count > 0 && (
            <div className="mt-3">
              <Stars value={product.rating.average} count={product.rating.count} />
            </div>
          )}

          {product.shortDescription && (
            <p className="mt-5 max-w-lg font-sans text-[14.5px] leading-relaxed text-ink-dim">
              {product.shortDescription}
            </p>
          )}

          <div className="mt-8">
            <BuyBox
              productId={product.id}
              title={product.title}
              variants={variants}
              onVariantChange={onVariantChange}
              // Read from the product's own specifications rather than
              // assumed — a piece with no stated fit gets a guide that
              // admits as much.
              fit={
                specifications.find((s) => s.label.toLowerCase() === 'fit')?.value ?? null
              }
            />
          </div>

          <div className="mt-10 border-t border-line">
            {product.description && (
              <Accordion title="Description" defaultOpen>
                <div className="space-y-3 font-sans text-[14px] leading-relaxed text-ink-dim">
                  {product.description.split('\n').filter(Boolean).map((p, i) => (
                    <p key={i}>{p}</p>
                  ))}
                </div>
              </Accordion>
            )}

            {specifications.length > 0 && (
              <Accordion title="Details">
                <dl className="divide-y divide-line-soft">
                  {specifications.map((s) => (
                    <div key={s.label} className="flex justify-between gap-6 py-2.5">
                      <dt className="font-sans text-[13px] text-ink-dim">{s.label}</dt>
                      <dd className="text-right font-sans text-[13px] text-ink-bright">
                        {s.value}
                      </dd>
                    </div>
                  ))}
                </dl>
              </Accordion>
            )}
          </div>
        </div>
      </div>
    </article>
  );
}
