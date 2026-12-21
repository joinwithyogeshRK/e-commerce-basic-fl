'use client';

import Image from 'next/image';
import Link from 'next/link';
import { Minus, Plus, RotateCcw, ShieldCheck, ShoppingBag, Truck, Trash2 } from 'lucide-react';
import { money } from '@/lib/format';
import { useCart } from '@/components/cart/CartProvider';
import EmptyBagSuggestions from '@/components/cart/EmptyBagSuggestions';

export default function CartPage() {
  const { cart, loading, failedToLoad, busy, setQuantity, remove, refresh } = useCart();

  if (loading) {
    return (
      <div className="shell py-20">
        <div className="h-8 w-48 animate-pulse bg-surface-2" />
        <div className="mt-10 space-y-3">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-32 animate-pulse bg-surface-2" />
          ))}
        </div>
      </div>
    );
  }

  // Checked BEFORE the empty case. A read that never succeeded leaves `cart`
  // as the EMPTY placeholder, which is indistinguishable from a bag the
  // customer emptied — and telling someone with items that their bag is empty
  // is the worst available answer.
  if (failedToLoad) {
    return (
      <div className="shell flex min-h-[60vh] flex-col items-center justify-center gap-6 py-20 text-center">
        <ShoppingBag size={40} strokeWidth={1.25} className="text-ink-faint" />
        <h1 className="font-display text-d-sm font-bold uppercase text-ink-bright">
          We could not load your bag
        </h1>
        <p className="max-w-sm font-sans text-[14px] text-ink-dim">
          Nothing has been lost — we just could not reach it. Try again in a
          moment.
        </p>
        <button type="button" onClick={() => void refresh()} className="btn-primary">
          Try again
        </button>
      </div>
    );
  }

  if (cart.lines.length === 0) {
    return (
      <div className="shell flex flex-col items-center gap-6 py-20 text-center">
        <ShoppingBag size={40} strokeWidth={1.25} className="text-ink-faint" />
        <h1 className="font-display text-d-sm font-bold uppercase text-ink-bright">
          Your bag is empty
        </h1>
        <p className="max-w-sm font-sans text-[14px] text-ink-dim">
          Nothing in here yet. Everything in the store is one click away.
        </p>
        <Link href="/shop" className="btn-primary">
          Start shopping
        </Link>

        {/* Something to look at, rather than a screen of black. Renders
            nothing if the catalogue cannot be reached. */}
        <div className="mt-8 w-full max-w-5xl">
          <EmptyBagSuggestions />
        </div>
      </div>
    );
  }

  return (
    <>
      <header className="border-b border-line bg-black">
        <div className="shell py-10 lg:py-14">
          <p className="eyebrow mb-3">
            {cart.totalQuantity} {cart.totalQuantity === 1 ? 'item' : 'items'}
          </p>
          <h1 className="font-display text-d-sm font-bold uppercase text-ink-bright sm:text-d-lg">
            Your bag
          </h1>
        </div>
      </header>

      <div className="shell grid gap-10 py-10 lg:grid-cols-[1fr_360px] lg:gap-14 lg:py-14">
        <ul className="reveal-stagger space-y-4">
          {cart.lines.map((line) => (
            <li
              key={line.variantId}
              className="reveal-left card lift flex gap-5 p-4 sm:p-5"
            >
              <Link
                href={`/product/${line.productSlug}`}
                className="relative aspect-[3/4] w-24 shrink-0 overflow-hidden rounded-card bg-surface-2 sm:w-32"
              >
                {line.image?.url && (
                  <Image
                    src={line.image.url}
                    alt={line.image.alt || line.productTitle}
                    fill
                    sizes="128px"
                    className="object-cover"
                  />
                )}
              </Link>

              <div className="flex min-w-0 flex-1 flex-col">
                <div className="flex items-start justify-between gap-4">
                  <div className="min-w-0">
                    <Link
                      href={`/product/${line.productSlug}`}
                      className="font-display text-[18px] font-bold uppercase leading-tight text-ink-bright transition-colors hover:text-red"
                    >
                      {line.productTitle}
                    </Link>
                    <p className="mt-1 font-sans text-[12.5px] text-ink-dim">
                      {Object.entries(line.options)
                        .map(([k, v]) => `${k}: ${v}`)
                        .join(' · ') || line.sku}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => remove(line.variantId)}
                    aria-label={`Remove ${line.productTitle}`}
                    className="shrink-0 p-1.5 text-ink-faint transition-colors hover:text-red"
                  >
                    <Trash2 size={16} />
                  </button>
                </div>

                {line.issue && (
                  <p className="mt-3 border-l-2 border-red pl-3 font-sans text-[12.5px] text-red">
                    {line.issue}
                  </p>
                )}

                <div className="mt-auto flex flex-wrap items-center justify-between gap-4 pt-4">
                  <div className="flex items-center rounded-pill border border-line bg-surface-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setQuantity(line.variantId, line.quantity - 1)}
                      aria-label="Decrease quantity"
                      className="px-3 py-2 text-ink-dim transition-colors hover:text-ink-bright disabled:opacity-40"
                    >
                      <Minus size={14} />
                    </button>
                    <span className="min-w-9 text-center font-display text-[15px] font-bold text-ink-bright">
                      {line.quantity}
                    </span>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setQuantity(line.variantId, line.quantity + 1)}
                      aria-label="Increase quantity"
                      className="px-3 py-2 text-ink-dim transition-colors hover:text-ink-bright disabled:opacity-40"
                    >
                      <Plus size={14} />
                    </button>
                  </div>

                  <div className="text-right">
                    <p className="font-display text-[19px] font-bold text-ink-bright">
                      {money(Number(line.lineTotal), line.currency)}
                    </p>
                    {line.quantity > 1 && (
                      <p className="font-sans text-[12px] text-ink-faint">
                        {money(Number(line.unitPrice), line.currency)} each
                      </p>
                    )}
                    {/* What they are actually saving on this line. Computed
                        from the variant's own compare-at price, which the
                        serialiser already sends — never a percentage anyone
                        made up. Rendered only when there is a real saving. */}
                    {(() => {
                      const was = Number(line.compareAtPrice);
                      const now = Number(line.unitPrice);
                      if (!Number.isFinite(was) || was <= now) return null;
                      return (
                        <p className="mt-0.5 font-sans text-[12px] font-medium text-red">
                          Saving {money((was - now) * line.quantity, line.currency)}
                        </p>
                      );
                    })()}
                  </div>
                </div>
              </div>
            </li>
          ))}
        </ul>

        <aside className="reveal-right lg:sticky lg:top-28 lg:self-start">
          <div className="glass rounded-panel p-6">
            <h2 className="font-display text-[18px] font-bold uppercase text-ink-bright">
              Summary
            </h2>

            <div className="mt-5 space-y-3 border-b border-line pb-5">
              <Row label="Subtotal" value={money(Number(cart.subtotal), cart.currency)} />
              {/* Shipping and tax are computed by the server at checkout, from
                  a configured policy. Neither is guessed at here. */}
              <Row label="Shipping" value="Calculated at checkout" muted />
              <Row label="Tax" value="Calculated at checkout" muted />
            </div>

            <div className="flex items-baseline justify-between pt-5">
              <span className="font-display text-[15px] font-bold uppercase tracking-[0.04em] text-ink-dim">
                Total so far
              </span>
              <span className="font-display text-[28px] font-bold text-ink-bright">
                {money(Number(cart.subtotal), cart.currency)}
              </span>
            </div>

            <Link href="/checkout" className="btn-red mt-6 h-13 w-full rounded-card py-4">
              Checkout
            </Link>
            <Link
              href="/shop"
              className="mt-3 block text-center font-sans text-[13px] text-ink-dim transition-colors hover:text-ink-bright"
            >
              Keep shopping
            </Link>

            {/* Reassurance, not decoration. Each line is something the store
                actually does: the courier is booked after payment, stock is
                held at checkout, and no card details touch this domain. */}
            <ul className="mt-6 space-y-2.5 border-t border-line-soft pt-5">
              {[
                [ShieldCheck, 'Card details are entered with Razorpay, never here'],
                [Truck, 'Dispatched once payment clears'],
                [RotateCcw, 'Stock is held for you from checkout'],
              ].map(([Icon, text]) => {
                const I = Icon as typeof ShieldCheck;
                return (
                  <li key={text as string} className="flex items-start gap-2.5">
                    <I size={14} className="mt-0.5 shrink-0 text-ink-faint" />
                    <span className="font-sans text-[12.5px] leading-snug text-ink-dim">
                      {text as string}
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>
        </aside>
      </div>

      {/* Something to look at below the bag, rather than ending the page on a
          button. Renders nothing when the catalogue cannot be reached. */}
      <section className="shell pb-20">
        <EmptyBagSuggestions />
      </section>
    </>
  );
}

function Row({ label, value, muted = false }: { label: string; value: string; muted?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <span className="font-sans text-[13.5px] text-ink-dim">{label}</span>
      <span
        className={
          muted
            ? 'font-sans text-[12.5px] text-ink-faint'
            : 'font-display text-[16px] font-bold text-ink-bright'
        }
      >
        {value}
      </span>
    </div>
  );
}
