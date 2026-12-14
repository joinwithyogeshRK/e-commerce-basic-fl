'use client';

import Image from 'next/image';
import Link from 'next/link';
import { useState } from 'react';
import { AlertTriangle, ArrowRight, Loader2, Minus, Plus, Trash2 } from 'lucide-react';
import { useCart } from '@/lib/store';
import { money } from '@/lib/format';

/**
 * The bag.
 *
 * Reads the server cart, which re-evaluates price and availability on every
 * load — so a bag opened a week later shows today's prices and today's stock.
 *
 * Deliberately absent: delivery charges, taxes, discounts, promotion codes
 * and an order total. None of those are decided yet, and a number presented
 * as "total" before checkout exists would be a guess. The subtotal shown is
 * exactly the sum of the purchasable lines.
 *
 * Also absent: stock counts dressed as urgency. The only quantity surfaced
 * is a real limit the server enforced.
 */
export default function CartPage() {
  const { lines, subtotal, currency, loading, error, hasIssues, setQty, remove, clear } = useCart();
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [clearing, setClearing] = useState(false);

  const price = (n: number) => money(n, currency);
  const purchasable = lines.filter((l) => !l.unavailable);

  async function withBusy(key: string, fn: () => Promise<unknown>) {
    setBusyKey(key);
    try {
      await fn();
    } finally {
      setBusyKey(null);
    }
  }

  /* ---------- loading ---------- */
  if (loading) {
    return (
      <div className="shell py-20">
        <div className="flex items-center gap-2.5 text-[14px] text-ink-muted">
          <Loader2 size={16} className="animate-spin" /> Loading your bag…
        </div>
      </div>
    );
  }

  /* ---------- empty ---------- */
  if (lines.length === 0) {
    return (
      <div className="shell py-10">
        <h1 className="font-display text-[clamp(1.9rem,4vw,2.8rem)] font-semibold tracking-tight">
          Your bag
        </h1>
        <div className="card mt-8 flex flex-col items-center gap-3 px-6 py-24 text-center">
          <p className="font-display text-[22px]">Your bag is empty</p>
          <p className="max-w-[380px] text-[13.5px] text-ink-muted">
            Pieces you add will be kept here, on whichever device you sign in from.
          </p>
          <Link href="/shop" className="btn-primary mt-3">
            Continue shopping
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="shell py-10">
      <header className="flex flex-wrap items-end justify-between gap-4 border-b border-line pb-6">
        <div>
          <p className="eyebrow">Bag</p>
          <h1 className="mt-2 font-display text-[clamp(1.9rem,4vw,2.8rem)] font-semibold tracking-tight">
            Your bag
          </h1>
          <p className="mt-2 text-[13px] text-ink-muted">
            {lines.length} item{lines.length === 1 ? '' : 's'}
          </p>
        </div>
        <Link href="/shop" className="btn-secondary btn-sm">
          Continue shopping
        </Link>
      </header>

      {error && (
        <p role="alert" className="mt-5 rounded-xl border border-sale/30 bg-sale/5 px-4 py-3 text-[13px] text-sale">
          {error}
        </p>
      )}

      {hasIssues && (
        <div className="mt-5 flex items-start gap-2.5 rounded-xl border border-clay/40 bg-clay/5 px-4 py-3">
          <AlertTriangle size={15} className="mt-0.5 shrink-0 text-clay" />
          <p className="text-[13px] text-ink">
            Some pieces are no longer available in the quantity saved. They are marked below and
            are not included in the subtotal.
          </p>
        </div>
      )}

      <div className="flex flex-col gap-10 pt-8 lg:flex-row">
        {/* lines */}
        <div className="min-w-0 flex-1">
          <ul className="divide-y divide-line border-y border-line">
            {lines.map((line) => {
              const busy = busyKey === line.key;
              const options = Object.entries(line.options ?? {});
              const onSale = Boolean(line.compareAt && line.compareAt > line.price);

              return (
                <li
                  key={line.key}
                  className={`flex gap-4 py-6 transition-opacity sm:gap-5 ${busy ? 'opacity-50' : ''} ${
                    line.unavailable ? 'opacity-70' : ''
                  }`}
                >
                  <Link
                    href={`/product/${line.slug}`}
                    className="relative h-[108px] w-[86px] shrink-0 overflow-hidden rounded-xl border border-line bg-surface sm:h-[132px] sm:w-[106px]"
                  >
                    {line.image && (
                      <Image
                        src={line.image}
                        alt={line.name}
                        fill
                        sizes="106px"
                        className="object-contain p-2"
                      />
                    )}
                  </Link>

                  <div className="flex min-w-0 flex-1 flex-col">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <Link
                          href={`/product/${line.slug}`}
                          className="block text-[14.5px] font-medium hover:underline"
                        >
                          {line.name}
                        </Link>

                        {options.length > 0 && (
                          <dl className="mt-1.5 space-y-0.5">
                            {options.map(([key, value]) => (
                              <div key={key} className="flex gap-1.5 text-[12.5px] text-ink-muted">
                                <dt className="capitalize">{key}:</dt>
                                <dd className="text-ink">{value}</dd>
                              </div>
                            ))}
                          </dl>
                        )}

                        {line.sku && (
                          <p className="mt-1 font-mono text-[11.5px] text-ink-muted">{line.sku}</p>
                        )}
                      </div>

                      <button
                        aria-label={`Remove ${line.name}`}
                        disabled={busy}
                        onClick={() => withBusy(line.key, () => remove(line.key))}
                        className="rounded-full p-2 text-ink-muted transition-colors hover:bg-sale/10 hover:text-sale"
                      >
                        <Trash2 size={16} />
                      </button>
                    </div>

                    {line.unavailable && line.issue && (
                      <p className="mt-2 inline-flex w-fit items-center gap-1.5 rounded-full bg-sale/10 px-2.5 py-1 text-[11.5px] font-medium text-sale">
                        <AlertTriangle size={12} /> {line.issue}
                      </p>
                    )}

                    {!line.unavailable && line.issue && (
                      <p className="mt-2 text-[12px] text-clay">{line.issue}</p>
                    )}

                    {line.priceChanged && line.previousPrice !== undefined && (
                      <p className="mt-1.5 text-[12px] text-ink-muted">
                        Price changed since you added this — was{' '}
                        <span className="line-through">{price(line.previousPrice)}</span>
                      </p>
                    )}

                    <div className="mt-auto flex flex-wrap items-center justify-between gap-3 pt-4">
                      <div className="flex items-center gap-3.5 rounded-full border border-line px-3.5 py-2">
                        <button
                          aria-label="Decrease quantity"
                          disabled={busy || line.qty <= 1}
                          onClick={() => withBusy(line.key, () => setQty(line.key, line.qty - 1))}
                          className="text-ink-muted transition-colors hover:text-ink disabled:opacity-30"
                        >
                          <Minus size={14} />
                        </button>
                        <span className="min-w-[18px] text-center text-[13.5px] tabular-nums">
                          {line.qty}
                        </span>
                        <button
                          aria-label="Increase quantity"
                          disabled={
                            busy ||
                            line.unavailable ||
                            (typeof line.available === 'number' && line.qty >= line.available)
                          }
                          onClick={() => withBusy(line.key, () => setQty(line.key, line.qty + 1))}
                          className="text-ink-muted transition-colors hover:text-ink disabled:opacity-30"
                        >
                          <Plus size={14} />
                        </button>
                      </div>

                      <div className="text-right">
                        <p className="flex items-baseline justify-end gap-2 text-[14.5px]">
                          <span className={onSale ? 'text-sale' : ''}>
                            {price(line.price * line.qty)}
                          </span>
                          {onSale && (
                            <span className="text-[12px] text-ink-muted line-through">
                              {price(line.compareAt! * line.qty)}
                            </span>
                          )}
                        </p>
                        {line.qty > 1 && (
                          <p className="mt-0.5 text-[11.5px] text-ink-muted">
                            {price(line.price)} each
                          </p>
                        )}
                      </div>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>

          <button
            disabled={clearing}
            onClick={async () => {
              setClearing(true);
              try {
                await clear();
              } finally {
                setClearing(false);
              }
            }}
            className="mt-5 text-[12.5px] text-ink-muted underline underline-offset-2 transition-colors hover:text-sale"
          >
            {clearing ? 'Emptying…' : 'Empty bag'}
          </button>
        </div>

        {/* summary */}
        <aside className="w-full shrink-0 lg:w-[330px]">
          <div className="rounded-2xl border border-line bg-surface p-6 lg:sticky lg:top-24">
            <h2 className="text-[15px] font-medium">Summary</h2>

            <dl className="mt-5 space-y-2.5 text-[13.5px]">
              <div className="flex items-baseline justify-between">
                <dt className="text-ink-muted">
                  Subtotal
                  {purchasable.length !== lines.length && (
                    <span className="ml-1 text-[12px]">({purchasable.length} available)</span>
                  )}
                </dt>
                <dd className="font-medium tabular-nums">{price(subtotal)}</dd>
              </div>
            </dl>

            <p className="mt-4 border-t border-line pt-4 text-[12px] leading-relaxed text-ink-muted">
              Delivery and any applicable taxes are calculated at checkout. Items in your bag are
              not reserved — stock is confirmed when you check out.
            </p>

            <button
              disabled
              title="Checkout is not available yet"
              className="btn-primary mt-5 w-full cursor-not-allowed opacity-50"
            >
              Checkout <ArrowRight size={15} />
            </button>
            <p className="mt-2 text-center text-[11.5px] text-ink-muted">Checkout opens soon.</p>

            <Link
              href="/shop"
              className="mt-4 block text-center text-[12.5px] text-ink-muted underline underline-offset-2 hover:text-ink"
            >
              Continue shopping
            </Link>
          </div>
        </aside>
      </div>
    </div>
  );
}
