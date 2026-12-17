import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import ProductCard, { type ProductCardData } from '@/components/shop/ProductCard';

/**
 * A titled band of product cards — the home page's recurring unit.
 *
 * Renders nothing at all when it has no products. An e-commerce home page
 * with an empty "Best sellers" heading reads as broken; no heading reads as
 * a shorter page.
 */
export default function ProductSection({
  title,
  eyebrow,
  href,
  hrefLabel = 'View all',
  products,
  priority = false,
}: {
  title: string;
  eyebrow?: string;
  href?: string;
  hrefLabel?: string;
  products: ProductCardData[];
  priority?: boolean;
}) {
  if (products.length === 0) return null;

  return (
    <section className="shell py-16 lg:py-24">
      {/* Centred, like the reference — these bands read as chapter titles,
          not as left-aligned list headers. */}
      <div className="reveal mb-10 text-center">
        {eyebrow && <p className="eyebrow mb-2.5">{eyebrow}</p>}
        <h2 className="section-title">{title}</h2>
      </div>

      <div className="reveal-grid grid grid-cols-2 gap-x-3 gap-y-9 sm:grid-cols-3 lg:grid-cols-4 lg:gap-x-5 xl:grid-cols-5">
        {products.map((p, i) => (
          <ProductCard key={p.id} product={p} priority={priority && i < 5} />
        ))}
      </div>

      {href && (
        <div className="mt-11 text-center">
          <Link
            href={href}
            className="btn-ghost group"
          >
            {hrefLabel}
            <ArrowRight
              size={15}
              strokeWidth={2.25}
              className="transition-transform duration-300 ease-silk group-hover:translate-x-1"
            />
          </Link>
        </div>
      )}
    </section>
  );
}
