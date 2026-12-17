'use client';

import { useState } from 'react';
import { Check, Copy, Tag } from 'lucide-react';

/**
 * The store's one standing offer.
 *
 * Rendered only when a code is genuinely usable right now — active, inside
 * its window, not fully claimed. The layout checks that against the database
 * before this ever renders, so the bar cannot advertise a code that checkout
 * will refuse. A promo bar that lies is worse than no promo bar.
 *
 * Red because this is price action, which is the one thing `#E10600` is for
 * in this design. It is also the only saturated element above the fold, which
 * is what makes it the first thing the eye lands on.
 */
export default function PromoBar({
  code,
  description,
  endsAt,
}: {
  code: string;
  description: string | null;
  endsAt: string | null;
}) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard access can be refused. The code is on screen either way,
      // so this is a convenience failing, not the feature failing.
    }
  }

  const ends = endsAt
    ? new Date(endsAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })
    : null;

  return (
    <div className="relative overflow-hidden bg-red text-white">
      {/* A slow sheen travelling across the bar. Decoration, so it is hidden
          from assistive tech and stilled for anyone who asked for less motion. */}
      <div aria-hidden className="pointer-events-none absolute inset-0 promo-sheen" />

      <div className="shell relative flex min-h-9 flex-wrap items-center justify-center gap-x-3 gap-y-1 py-1.5 text-center">
        <Tag size={13} className="shrink-0" aria-hidden />

        {description && (
          <span className="font-sans text-[12px] uppercase tracking-label">{description}</span>
        )}

        <button
          type="button"
          onClick={copy}
          aria-label={`Copy discount code ${code}`}
          className="group inline-flex items-center gap-1.5 border border-white/40 px-2 py-0.5 font-display text-[12px] font-bold uppercase tracking-[0.14em] transition-colors hover:border-white hover:bg-white hover:text-red"
        >
          {code}
          {copied ? (
            <Check size={12} aria-hidden />
          ) : (
            <Copy size={12} className="opacity-60 group-hover:opacity-100" aria-hidden />
          )}
        </button>

        <span aria-live="polite" className="sr-only">
          {copied ? `${code} copied` : ''}
        </span>

        {ends && (
          <span className="font-sans text-[11px] uppercase tracking-label text-white/70">
            until {ends}
          </span>
        )}
      </div>
    </div>
  );
}
