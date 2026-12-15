'use client';

import Image from 'next/image';
import Link from 'next/link';
import { useEffect } from 'react';
import { Minus, Plus, ShoppingBag, Trash2, X } from 'lucide-react';
import { money } from '@/lib/format';
import { useCart } from '@/components/cart/CartProvider';

export default function CartDrawer() {
  const { cart, open, setOpen, setQuantity, remove, busy, failedToLoad, refresh } = useCart();

  useEffect(() => {
    document.body.style.overflow = open ? 'hidden' : '';
    return () => {
      document.body.style.overflow = '';
    };
  }, [open]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    if (open) window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, setOpen]);

  if (!open) return null;

  // Same distinction as /cart: `cart` is the EMPTY placeholder when no read
  // has ever succeeded, so "nothing in here yet" would be a guess, not a fact.
  const empty = cart.lines.length === 0;

  return (
    <div className="fixed inset-0 z-[85]" role="dialog" aria-modal="true" aria-label="Your bag">
      <button
        type="button"
        aria-label="Close bag"
        onClick={() => setOpen(false)}
        className="absolute inset-0 bg-black/75 backdrop-blur-sm"
      />

      <aside className="absolute inset-y-0 right-0 flex w-full max-w-md flex-col border-l border-line bg-base animate-slide-in-right">
        <header className="flex h-16 shrink-0 items-center justify-between border-b border-line px-5">
          <h2 className="font-display text-[19px] font-bold uppercase text-ink-bright">
            Your bag
            {cart.totalQuantity > 0 && (
              <span className="ml-2 font-sans text-[13px] font-normal normal-case text-ink-dim">
                ({cart.totalQuantity})
              </span>
            )}
          </h2>
          <button
            type="button"
            onClick={() => setOpen(false)}
            aria-label="Close bag"
            className="p-2 text-ink-dim transition-colors hover:text-ink-bright"
          >
            <X size={20} />
          </button>
        </header>

        {failedToLoad ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-5 px-8 text-center">
            <ShoppingBag size={34} strokeWidth={1.25} className="text-ink-faint" />
            <p className="font-display text-[20px] font-bold uppercase text-ink-bright">
              We could not load your bag
            </p>
            <button type="button" onClick={() => void refresh()} className="btn-primary btn-sm">
              Try again
            </button>
          </div>
        ) : empty ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-5 px-8 text-center">
            <ShoppingBag size={34} strokeWidth={1.25} className="text-ink-faint" />
            <p className="font-display text-[20px] font-bold uppercase text-ink-bright">
              Nothing in here yet
            </p>
            <Link href="/shop" onClick={() => setOpen(false)} className="btn-primary btn-sm">
              Start shopping
            </Link>
          </div>
        ) : (
          <>
            <ul className="flex-1 divide-y divide-line-soft overflow-y-auto px-5">
              {cart.lines.map((line) => (
                <li key={line.variantId} className="flex gap-4 py-5">
                  <Link
                    href={`/product/${line.productSlug}`}
                    onClick={() => setOpen(false)}
                    className="relative aspect-[3/4] w-20 shrink-0 overflow-hidden bg-surface-2"
                  >
                    {line.image?.url ? (
                      <Image
                        src={line.image.url}
                        alt={line.image.alt || line.productTitle}
                        fill
                        sizes="80px"
                        className="object-cover"
                      />
                    ) : null}
                  </Link>

                  <div className="min-w-0 flex-1">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <Link
                          href={`/product/${line.productSlug}`}
                          onClick={() => setOpen(false)}
                          className="block truncate font-sans text-[13.5px] font-medium text-ink-bright hover:text-red"
                        >
                          {line.productTitle}
                        </Link>
                        <p className="mt-0.5 truncate font-sans text-[12px] text-ink-dim">
                          {Object.values(line.options).join(' · ') || line.sku}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => remove(line.variantId)}
                        aria-label={`Remove ${line.productTitle}`}
                        className="shrink-0 p-1 text-ink-faint transition-colors hover:text-red"
                      >
                        <Trash2 size={15} />
                      </button>
                    </div>

                    {/* The server reports per-line problems — a price move or a
                        stock drop since the item went in. Showing it on the
                        line is the only place it is actionable. */}
                    {line.issue && (
                      <p className="mt-2 border-l-2 border-red pl-2 font-sans text-[11.5px] text-red">
                        {line.issue}
                      </p>
                    )}

                    <div className="mt-3 flex items-center justify-between gap-3">
                      <div className="flex items-center border border-line">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => setQuantity(line.variantId, line.quantity - 1)}
                          aria-label="Decrease quantity"
                          className="px-2.5 py-1.5 text-ink-dim transition-colors hover:text-ink-bright disabled:opacity-40"
                        >
                          <Minus size={13} />
                        </button>
                        <span className="min-w-7 text-center font-display text-[14px] font-bold text-ink-bright">
                          {line.quantity}
                        </span>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => setQuantity(line.variantId, line.quantity + 1)}
                          aria-label="Increase quantity"
                          className="px-2.5 py-1.5 text-ink-dim transition-colors hover:text-ink-bright disabled:opacity-40"
                        >
                          <Plus size={13} />
                        </button>
                      </div>
                      <span className="font-display text-[16px] font-bold text-ink-bright">
                        {money(Number(line.lineTotal), line.currency)}
                      </span>
                    </div>
                  </div>
                </li>
              ))}
            </ul>

            <footer className="shrink-0 border-t border-line px-5 py-5">
              <div className="flex items-baseline justify-between">
                <span className="font-display text-[15px] font-bold uppercase tracking-[0.04em] text-ink-dim">
                  Subtotal
                </span>
                <span className="font-display text-[26px] font-bold text-ink-bright">
                  {money(Number(cart.subtotal), cart.currency)}
                </span>
              </div>
              {/* No shipping or tax figure here: the store has not configured
                  either, and quoting one before checkout computes it is how
                  the last build ended up charging an invented 8%. */}
              <p className="mt-1 font-sans text-[12px] text-ink-faint">
                Shipping and tax are calculated at checkout.
              </p>
              <div className="mt-5 grid gap-2.5">
                <Link href="/checkout" onClick={() => setOpen(false)} className="btn-red w-full">
                  Checkout
                </Link>
                <Link href="/cart" onClick={() => setOpen(false)} className="btn-ghost w-full">
                  View bag
                </Link>
              </div>
            </footer>
          </>
        )}
      </aside>
    </div>
  );
}
