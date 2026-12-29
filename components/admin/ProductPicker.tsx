'use client';

import { useEffect, useRef, useState } from 'react';
import Image from 'next/image';
import { Search, X } from 'lucide-react';
import { api } from '@/lib/api';

/**
 * Pick a garment, or several, by searching the catalogue.
 *
 * ── Why a search and not a dropdown ────────────────────────────────────────
 * A dropdown is fine for a dozen categories. A catalogue is not a dozen —
 * it is however many products the shop sells, and a select with every one
 * of them in it is unusable by the time it matters.
 *
 * ── Why the chosen products keep their order ───────────────────────────────
 * A hand-picked row is picked in an order. The value is an array and new
 * choices append to it, so the first five a merchandiser clicks are the
 * first five on the page. Removing one does not resort the rest.
 *
 * ── Why it stores slugs ────────────────────────────────────────────────────
 * The section config stores what the storefront needs to build a link. A
 * slug is that; an id would need a second lookup on every render, and a
 * title would break the moment someone renames a product.
 */

type Hit = { slug: string; title: string; image: { url: string } | null };

export default function ProductPicker({
  value,
  multiple,
  onChange,
}: {
  value: string | string[] | undefined;
  multiple: boolean;
  onChange: (v: string | string[] | undefined) => void;
}) {
  const chosen: string[] = multiple
    ? Array.isArray(value)
      ? value
      : []
    : value
      ? [String(value)]
      : [];

  const [term, setTerm] = useState('');
  const [hits, setHits] = useState<Hit[]>([]);
  const [loading, setLoading] = useState(false);
  /** Guards against a slow early search overwriting a fast later one. */
  const sequence = useRef(0);

  useEffect(() => {
    const q = term.trim();
    if (q.length < 2) {
      setHits([]);
      return;
    }
    const mine = ++sequence.current;
    const id = window.setTimeout(async () => {
      setLoading(true);
      try {
        const r = await api.get<{ items: Hit[] }>(
          `/catalog/products?q=${encodeURIComponent(q)}&limit=8`
        );
        if (mine === sequence.current) setHits(r.items ?? []);
      } catch {
        if (mine === sequence.current) setHits([]);
      } finally {
        if (mine === sequence.current) setLoading(false);
      }
    }, 250);
    return () => window.clearTimeout(id);
  }, [term]);

  const pick = (slug: string) => {
    if (multiple) {
      if (chosen.includes(slug)) return;
      onChange([...chosen, slug]);
    } else {
      onChange(slug);
    }
    setTerm('');
    setHits([]);
  };

  const drop = (slug: string) => {
    if (multiple) onChange(chosen.filter((s) => s !== slug));
    else onChange(undefined);
  };

  return (
    <div className="mt-1.5">
      {chosen.length > 0 && (
        <ul className="mb-2 flex flex-wrap gap-2">
          {chosen.map((slug, i) => (
            <li
              key={slug}
              className="inline-flex items-center gap-2 rounded-pill border border-line bg-surface-2 py-1 pl-3 pr-1.5"
            >
              {multiple && (
                <span className="font-mono text-[10.5px] text-ink-muted">{i + 1}</span>
              )}
              <span className="text-[12.5px]">{slug}</span>
              <button
                type="button"
                aria-label={`Remove ${slug}`}
                onClick={() => drop(slug)}
                className="flex h-5 w-5 items-center justify-center rounded-full text-ink-muted hover:bg-ink/10 hover:text-ink"
              >
                <X size={12} />
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className="relative">
        <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-muted">
          <Search size={14} aria-hidden />
        </span>
        <input
          type="text"
          value={term}
          onChange={(e) => setTerm(e.target.value)}
          placeholder={
            multiple ? 'Search to add a product…' : chosen.length ? 'Search to replace…' : 'Search a product…'
          }
          aria-label="Search products"
          className="field pl-9"
        />
      </div>

      {term.trim().length >= 2 && (
        <ul className="mt-1.5 max-h-60 overflow-y-auto rounded-card border border-line bg-surface">
          {loading && <li className="px-3 py-2.5 text-[12.5px] text-ink-muted">Searching…</li>}
          {!loading && hits.length === 0 && (
            <li className="px-3 py-2.5 text-[12.5px] text-ink-muted">Nothing matches.</li>
          )}
          {hits.map((h) => (
            <li key={h.slug}>
              <button
                type="button"
                onClick={() => pick(h.slug)}
                disabled={chosen.includes(h.slug)}
                className="flex w-full items-center gap-3 px-3 py-2 text-left hover:bg-surface-2 disabled:opacity-40"
              >
                <span className="relative block h-9 w-7 shrink-0 overflow-hidden rounded-sm bg-surface-2">
                  {h.image?.url && (
                    <Image src={h.image.url} alt="" aria-hidden fill sizes="28px" className="object-cover" />
                  )}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px]">{h.title}</span>
                  <span className="block truncate font-mono text-[11px] text-ink-muted">{h.slug}</span>
                </span>
                {chosen.includes(h.slug) && (
                  <span className="text-[11px] text-ink-muted">Added</span>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
