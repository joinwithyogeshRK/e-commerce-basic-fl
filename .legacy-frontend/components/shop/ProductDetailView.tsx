'use client';

import Image from 'next/image';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import { motion } from 'framer-motion';
import { Check, ChevronLeft, Heart, Minus, Plus, RotateCcw, Ruler, Truck } from 'lucide-react';
import { useCart, useMisc } from '@/lib/store';
import { money } from '@/lib/format';
import { sizeGuide } from '@/lib/seed';
import Rating from '@/components/ui/Rating';
import ProductCard from '@/components/shop/ProductCard';
import { STOCK_UNKNOWN } from '@/modules/catalog/view-adapter';
import {
  buildOptionDimensions,
  describeSelection,
  hasNoSelectableOptions,
  initialSelection,
  reachableValues,
  resolveVariant,
  type SelectableVariant,
  type Selection,
} from '@/modules/catalog/variant-options';
import type { Product } from '@/lib/types';

/**
 * Product detail.
 *
 * Client-side for the buy box only; the product itself is loaded on the
 * server and passed in, so a draft never reaches the browser and the page is
 * renderable without JavaScript running first.
 *
 * Two things the previous version displayed have been removed rather than
 * reimplemented:
 *
 *  - The stock line ("Only 3 left"). Inventory is not modelled until Phase 4,
 *    so any number here would be invented. An urgency cue that is not backed
 *    by real stock is a lie to the customer.
 *  - The three hard-coded "verified buyer" reviews. They were fabricated and
 *    presented as genuine. The review count now comes from the database,
 *    which currently reports zero.
 */

export default function ProductDetailView({
  product,
  variants,
  related,
  currency,
  breadcrumbs,
}: {
  product: Product;
  /** Purchasable variants; the selectors below are derived from these. */
  variants: SelectableVariant[];
  related: Product[];
  currency: string;
  breadcrumbs: { name: string; slug: string }[];
}) {
  const { add } = useCart();
  const { toggleWish, isWished, toast } = useMisc();
  const router = useRouter();

  const dimensions = useMemo(() => buildOptionDimensions(variants), [variants]);
  const [selection, setSelection] = useState<Selection>(() => initialSelection(variants));
  const [qty, setQty] = useState(1);
  const [incomplete, setIncomplete] = useState(false);
  const [guide, setGuide] = useState(false);

  /**
   * The chosen variant, or null while the selection is incomplete or names a
   * combination that was never stocked. Everything priced on this page reads
   * from it, so the displayed price can never belong to a different variant
   * than the one the Add button would put in the bag.
   */
  const selected = useMemo(() => resolveVariant(variants, selection), [variants, selection]);
  const nothingToChoose = useMemo(() => hasNoSelectableOptions(variants), [variants]);

  // Price shown before a choice is made is the product's "from" price.
  const unitPrice = selected ? selected.price / 100 : product.price;
  const compareAt = selected
    ? selected.compareAtPrice
      ? selected.compareAtPrice / 100
      : undefined
    : product.compareAt;
  const onSale = Boolean(compareAt && compareAt > unitPrice);

  const wished = isWished(product.id);
  const guideRows = product.category === 'footwear' ? sizeGuide.footwear : sizeGuide.clothing;
  const stockKnown = product.stock !== STOCK_UNKNOWN;

  // A size guide only helps where a size dimension exists.
  const showSizeGuide = dimensions.some((d) => /^size$/i.test(d.key));

  // Gallery follows the selection when the chosen variant has its own image.
  const heroImage =
    selected?.imageUrl ??
    product.colors.find((c) => c.name === (selection.color ?? selection.colour))?.image ??
    product.colors[0]?.image ??
    '';
  const heroAlt = selected
    ? `${product.name} — ${describeSelection(selected, dimensions) || 'product photograph'}`
    : product.name;

  const price = (n: number) => money(n, currency);

  const choose = (key: string, value: string) => {
    setIncomplete(false);
    setSelection((prev) => (prev[key] === value ? prev : { ...prev, [key]: value }));
  };

  const addToBag = (goToCheckout = false) => {
    // Requirement: never add without an exactly resolved purchasable variant.
    if (!selected) {
      setIncomplete(true);
      return;
    }
    add(product, {
      qty,
      silent: goToCheckout,
      variant: {
        id: selected.id,
        sku: selected.sku,
        price: selected.price / 100,
        options: Object.fromEntries(
          dimensions.map((d) => [d.key, selection[d.key]]).filter(([, v]) => v)
        ) as Record<string, string>,
        optionLabel: describeSelection(selected, dimensions),
        image: selected.imageUrl,
      },
    });
    if (goToCheckout) router.push('/checkout');
    else toast(`${product.name} added to bag`);
  };

  return (
    <div className="shell py-8">
      <nav aria-label="Breadcrumb" className="mb-6 flex items-center gap-1.5 text-[13px] text-ink-muted">
        <button onClick={() => router.back()} className="inline-flex items-center gap-1.5 hover:text-ink">
          <ChevronLeft size={15} /> Back
        </button>
        {breadcrumbs.map((b) => (
          <span key={b.slug} className="flex items-center gap-1.5">
            <span aria-hidden>/</span>
            <Link href={`/category/${b.slug}`} className="hover:text-ink hover:underline">
              {b.name}
            </Link>
          </span>
        ))}
      </nav>

      <div className="grid gap-10 lg:grid-cols-2 lg:gap-14">
        {/* gallery */}
        <div>
          <motion.div
            key={heroImage}
            initial={{ opacity: 0.4, scale: 0.99 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ duration: 0.4, ease: [0.16, 1, 0.3, 1] }}
            className="relative aspect-square overflow-hidden rounded-3xl border border-line bg-surface"
          >
            {heroImage && (
              <Image
                src={heroImage}
                alt={heroAlt}
                fill
                priority
                sizes="(max-width:1024px) 100vw, 50vw"
                className="object-contain p-10"
              />
            )}
            {onSale && (
              <span className="absolute left-4 top-4 rounded-full bg-sale px-3 py-1 text-[11px] font-medium text-white">
                Save {price(compareAt! - unitPrice)}
              </span>
            )}
          </motion.div>

          {product.colors.length > 1 && (
            <div className="mt-3 grid grid-cols-4 gap-3">
              {product.colors.map((c) => (
                <button
                  key={c.name}
                  onClick={() => {
                    const swatch = dimensions.find((d) => d.kind === 'swatch');
                    if (swatch) choose(swatch.key, c.name);
                  }}
                  className={`relative aspect-square overflow-hidden rounded-2xl border bg-surface transition-colors ${
                    (selection.color ?? selection.colour) === c.name
                      ? 'border-ink'
                      : 'border-line hover:border-line-strong'
                  }`}
                >
                  <Image src={c.image} alt={c.name} fill sizes="120px" className="object-contain p-3" />
                </button>
              ))}
            </div>
          )}
        </div>

        {/* buy box */}
        <div>
          <p className="eyebrow">{product.brand} · {product.subcategory}</p>
          <h1 className="mt-2.5 font-display text-[clamp(1.8rem,3.6vw,2.5rem)] font-semibold leading-tight tracking-tight">
            {product.name}
          </h1>

          {product.reviewCount > 0 && (
            <div className="mt-3 flex items-center gap-4">
              <Rating value={product.rating} count={product.reviewCount} />
            </div>
          )}

          <div className="mt-5 flex items-baseline gap-3">
            <span className={`text-[26px] font-medium ${onSale ? 'text-sale' : ''}`}>
              {/*
                Before a choice is made this is the product's "from" price and
                is labelled as such; once a variant resolves it is that
                variant's own price. The two are never conflated.
              */}
              {price(unitPrice)}
            </span>
            {onSale && (
              <span className="text-[16px] text-ink-muted line-through">{price(compareAt!)}</span>
            )}
            {!selected && dimensions.length > 0 && (
              <span className="text-[12px] text-ink-muted">from</span>
            )}
          </div>

          {selected && (
            <p className="mt-1.5 text-[12px] text-ink-muted">
              SKU {selected.sku}
              {!selected.isActive && ' · unavailable'}
            </p>
          )}

          <p className="mt-5 max-w-[520px] text-[14.5px] leading-relaxed text-ink-muted">
            {product.description}
          </p>

          {/*
            Purchasable options.

            Rendered from the dimensions discovered in the variant data, so a
            strap, a length or a width works with no change here. A value that
            no longer leads to a stocked combination is disabled rather than
            hidden, so the shopper can see it exists and why it is unavailable.
          */}
          {!nothingToChoose &&
            dimensions.map((dimension) => {
              const reachable = reachableValues(variants, selection, dimension.key);
              const chosen = selection[dimension.key];

              return (
                <div key={dimension.key} className="mt-7">
                  <div className="flex items-baseline justify-between">
                    <p className="label">{dimension.label}</p>
                    {dimension.key.toLowerCase().includes('size') && showSizeGuide ? (
                      <button
                        onClick={() => setGuide((g) => !g)}
                        className="inline-flex items-center gap-1.5 text-[12px] text-ink-muted underline underline-offset-2 hover:text-ink"
                      >
                        <Ruler size={13} /> Size guide
                      </button>
                    ) : (
                      chosen && <p className="text-[13px] text-ink-muted">{chosen}</p>
                    )}
                  </div>

                  {dimension.kind === 'swatch' ? (
                    <div className="mt-2 flex flex-wrap gap-2.5">
                      {dimension.values.map((value) => {
                        const disabled = !reachable.has(value.value);
                        return (
                          <button
                            key={value.value}
                            aria-label={value.label}
                            aria-pressed={chosen === value.value}
                            title={disabled ? `${value.label} — unavailable` : value.label}
                            disabled={disabled}
                            onClick={() => choose(dimension.key, value.value)}
                            className={`h-9 w-9 rounded-full border-2 transition-transform ${
                              chosen === value.value
                                ? 'scale-105 border-ink'
                                : 'border-line hover:border-line-strong'
                            } ${disabled ? 'cursor-not-allowed opacity-30' : ''}`}
                            style={{ backgroundColor: value.hex ?? '#d8d3cb' }}
                          />
                        );
                      })}
                    </div>
                  ) : (
                    <div className="mt-2 flex flex-wrap gap-2">
                      {dimension.values.map((value) => {
                        const disabled = !reachable.has(value.value);
                        return (
                          <button
                            key={value.value}
                            aria-pressed={chosen === value.value}
                            disabled={disabled}
                            onClick={() => choose(dimension.key, value.value)}
                            className={`min-w-[60px] rounded-xl border px-4 py-2.5 text-[13px] transition-colors ${
                              chosen === value.value
                                ? 'border-ink bg-ink text-paper'
                                : 'border-line hover:border-ink'
                            } ${disabled ? 'cursor-not-allowed text-ink-muted/40 line-through hover:border-line' : ''}`}
                          >
                            {value.label}
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {dimension.key.toLowerCase().includes('size') && guide && (
                    <div className="mt-4 overflow-hidden rounded-2xl border border-line">
                      <table className="w-full text-[12.5px]">
                        <tbody>
                          {guideRows.map((r, i) => (
                            <tr key={r.size} className={i % 2 ? 'bg-paper' : 'bg-surface'}>
                              <td className="px-4 py-2 font-medium">{r.size}</td>
                              {Object.entries(r)
                                .filter(([k]) => k !== 'size')
                                .map(([k, v]) => (
                                  <td key={k} className="px-4 py-2 text-ink-muted">{v}</td>
                                ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              );
            })}

          {incomplete && !selected && (
            <p role="alert" className="mt-3 text-[12px] text-sale">
              {dimensions
                .filter((d) => !selection[d.key])
                .map((d) => d.label.toLowerCase())
                .join(' and ') || 'That combination'}
              {dimensions.every((d) => selection[d.key])
                ? ' is not available. Choose another combination.'
                : ' — please choose before adding to the bag.'}
            </p>
          )}

          {/* qty + actions */}
          <div className="mt-7 flex items-center gap-3">
            <div className="flex items-center gap-4 rounded-full border border-line px-4 py-2.5">
              <button
                aria-label="Decrease quantity"
                onClick={() => setQty((q) => Math.max(1, q - 1))}
                className="text-ink-muted hover:text-ink"
              >
                <Minus size={15} />
              </button>
              <span className="min-w-[18px] text-center text-[14px] tabular-nums">{qty}</span>
              <button
                aria-label="Increase quantity"
                onClick={() => setQty((q) => Math.min(10, q + 1))}
                className="text-ink-muted hover:text-ink"
              >
                <Plus size={15} />
              </button>
            </div>
            <button
              onClick={() => {
                toggleWish(product.id);
                toast(wished ? 'Removed from wishlist' : 'Saved to wishlist');
              }}
              aria-label="Save to wishlist"
              className="flex h-[46px] w-[46px] items-center justify-center rounded-full border border-line transition-colors hover:border-ink"
            >
              <Heart size={17} className={wished ? 'fill-clay text-clay' : ''} />
            </button>
          </div>

          <div className="mt-4 grid gap-2.5 sm:grid-cols-2">
            <button
              onClick={() => addToBag(false)}
              // Disabled until a variant is resolved: the price on screen and
              // the thing added to the bag must be the same object.
              disabled={!selected || (stockKnown && product.stock === 0)}
              className="btn-primary w-full"
            >
              {selected ? `Add to bag · ${price(unitPrice * qty)}` : 'Select options'}
            </button>
            <button
              onClick={() => addToBag(true)}
              disabled={!selected || (stockKnown && product.stock === 0)}
              className="btn-secondary w-full"
            >
              Buy it now
            </button>
          </div>

          <ul className="mt-7 space-y-2.5 border-t border-line pt-6 text-[13px] text-ink-muted">
            <li className="flex items-center gap-2.5">
              <Truck size={15} className="text-forest" /> Free standard shipping, 4–6 business days
            </li>
            <li className="flex items-center gap-2.5">
              <RotateCcw size={15} className="text-forest" /> Free returns and exchanges for 30 days
            </li>
            {product.material && (
              <li className="flex items-center gap-2.5">
                <Check size={15} className="text-forest" /> {product.material}
              </li>
            )}
          </ul>

          <div className="mt-8 space-y-4 border-t border-line pt-6">
            {product.details.length > 0 && (
              <Accordion title="Details">
                <ul className="space-y-1.5">
                  {product.details.map((d) => (
                    <li key={d} className="flex gap-2"><span className="text-ink-muted">—</span>{d}</li>
                  ))}
                </ul>
              </Accordion>
            )}
            {(product.material || product.care) && (
              <Accordion title="Material & care">
                {product.material && <p>{product.material}</p>}
                {product.care && <p className="mt-1.5">{product.care}</p>}
              </Accordion>
            )}
            <Accordion title={`Reviews (${product.reviewCount})`}>
              {product.reviewCount === 0 ? (
                <p>No reviews yet. Reviews appear here once verified buyers leave them.</p>
              ) : (
                <p>{product.reviewCount} verified review{product.reviewCount === 1 ? '' : 's'}.</p>
              )}
            </Accordion>
          </div>
        </div>
      </div>

      {related.length > 0 && (
        <section className="mt-20 border-t border-line pt-12">
          <h2 className="font-display text-[24px] font-semibold tracking-tight">You might also like</h2>
          <div className="mt-7 grid grid-cols-2 gap-x-4 gap-y-9 lg:grid-cols-4">
            {related.map((p, i) => (
              <ProductCard key={p.id} product={p} index={i} />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

function Accordion({ title, children }: { title: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="border-b border-line pb-4">
      <button
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center justify-between py-1 text-left text-[14px] font-medium"
      >
        {title}
        <Plus size={16} className={`text-ink-muted transition-transform duration-300 ${open ? 'rotate-45' : ''}`} />
      </button>
      {open && <div className="pt-3 text-[13.5px] leading-relaxed text-ink-muted">{children}</div>}
    </div>
  );
}
