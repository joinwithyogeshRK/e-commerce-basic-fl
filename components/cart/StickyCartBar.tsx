'use client';

import { useEffect, useState } from 'react';
import { ShoppingBag, X } from 'lucide-react';
import { money } from '@/lib/format';
import { useCart } from '@/components/cart/CartProvider';

/**
 * Floating bag bar — the pill that follows the reference's pages once there
 * is something in the bag.
 *
 * Theirs doubles as a bundle-progress meter ("1/3 · add 1 more"). Without a
 * promotion engine there is no threshold to count towards, so this shows what
 * is actually true: how many items, and what they come to. The ring fills
 * against quantity so the shape of the component survives for the day a real
 * threshold exists.
 *
 * It hides itself on `/cart` and `/checkout`, where it would sit on top of
 * the same information.
 */
export default function StickyCartBar() {
  const { cart, setOpen, loading } = useCart();
  const [dismissed, setDismissed] = useState(false);
  const [path, setPath] = useState('');

  useEffect(() => {
    setPath(window.location.pathname);
  }, []);

  // A new item re-opens the bar: dismissing is "not now", not "never".
  useEffect(() => {
    if (cart.totalQuantity > 0) setDismissed(false);
  }, [cart.totalQuantity]);

  if (loading || dismissed) return null;
  if (cart.totalQuantity === 0) return null;
  if (path === '/cart' || path === '/checkout') return null;

  const qty = cart.totalQuantity;
  const ringTarget = 3;
  const progress = Math.min(qty / ringTarget, 1);
  const circumference = 2 * Math.PI * 15;

  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-5 z-[60] flex justify-center px-4">
      <div className="pointer-events-auto flex items-center gap-3 rounded-full border border-line-bright bg-black/92 py-2 pl-2.5 pr-2.5 shadow-lift backdrop-blur-md">
        {/* Quantity ring */}
        <span className="relative flex h-10 w-10 shrink-0 items-center justify-center">
          <svg viewBox="0 0 36 36" className="absolute inset-0 -rotate-90" aria-hidden>
            <circle cx="18" cy="18" r="15" fill="none" stroke="#2E2E2E" strokeWidth="2.5" />
            <circle
              cx="18"
              cy="18"
              r="15"
              fill="none"
              stroke="#E10600"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeDasharray={circumference}
              strokeDashoffset={circumference * (1 - progress)}
              className="transition-[stroke-dashoffset] duration-500 ease-silk"
            />
          </svg>
          <span className="font-display text-[13px] font-bold tabular-nums text-white">
            {qty}
          </span>
        </span>

        <span className="hidden min-w-0 pr-1 sm:block">
          <span className="block font-display text-[14px] font-bold uppercase leading-tight text-white">
            {qty} {qty === 1 ? 'item' : 'items'} in your bag
          </span>
          <span className="block font-sans text-[12px] text-ink-dim">
            {money(Number(cart.subtotal), cart.currency)} · shipping at checkout
          </span>
        </span>

        <button
          type="button"
          onClick={() => setOpen(true)}
          className="flex shrink-0 items-center gap-2 rounded-full bg-white px-5 py-2.5 font-display text-[14px] font-bold uppercase tracking-[0.04em] text-black transition-colors hover:bg-red hover:text-white"
        >
          <ShoppingBag size={15} strokeWidth={2.25} />
          Bag
        </button>

        <button
          type="button"
          onClick={() => setDismissed(true)}
          aria-label="Hide bag bar"
          className="shrink-0 p-1.5 text-ink-faint transition-colors hover:text-ink-bright"
        >
          <X size={15} />
        </button>
      </div>
    </div>
  );
}
