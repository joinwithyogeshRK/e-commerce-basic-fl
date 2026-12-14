'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Search, X } from 'lucide-react';
import { api } from '@/lib/api';

type Suggestion = { slug: string; title: string };

/**
 * Type-ahead over the catalogue.
 *
 * Suggestions come from `/catalog/suggest`, which matches on a title prefix.
 * Submitting goes to `/search`, which runs full-text and will find terms the
 * prefix match cannot — so an empty suggestion list is never presented as
 * "no results", only as "nothing to shortcut to yet".
 */
export default function SearchOverlay({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [term, setTerm] = useState('');
  const [items, setItems] = useState<Suggestion[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);
  const router = useRouter();

  useEffect(() => {
    if (open) {
      setTerm('');
      setItems([]);
      // The input only exists once the overlay is mounted.
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    if (open) window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  useEffect(() => {
    const q = term.trim();
    if (q.length < 2) {
      setItems([]);
      return;
    }
    // Debounced so a fast typist fires one request, not eight.
    const id = setTimeout(() => {
      api
        .get<{ items: Suggestion[] }>(`/catalog/suggest?q=${encodeURIComponent(q)}`)
        .then((d) => setItems(d.items ?? []))
        .catch(() => setItems([]));
    }, 180);
    return () => clearTimeout(id);
  }, [term]);

  if (!open) return null;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const q = term.trim();
    if (!q) return;
    onClose();
    router.push(`/search?q=${encodeURIComponent(q)}`);
  };

  return (
    <div className="fixed inset-0 z-[80]">
      <button
        type="button"
        aria-label="Close search"
        onClick={onClose}
        className="absolute inset-0 bg-black/80 backdrop-blur-sm"
      />
      <div className="relative mx-auto mt-0 w-full border-b border-line bg-base">
        <div className="shell py-5">
          <form onSubmit={submit} className="flex items-center gap-3">
            <Search size={22} strokeWidth={1.75} className="shrink-0 text-ink-dim" />
            <input
              ref={inputRef}
              value={term}
              onChange={(e) => setTerm(e.target.value)}
              placeholder="Search for a piece, a fabric, a fit…"
              aria-label="Search products"
              className="w-full bg-transparent py-2 font-display text-[22px] font-bold uppercase tracking-[0.01em] text-ink-bright outline-none placeholder:font-sans placeholder:text-[15px] placeholder:font-normal placeholder:normal-case placeholder:tracking-normal placeholder:text-ink-faint sm:text-[28px]"
            />
            <button
              type="button"
              onClick={onClose}
              aria-label="Close search"
              className="shrink-0 p-2 text-ink-dim hover:text-ink-bright"
            >
              <X size={22} />
            </button>
          </form>

          {items.length > 0 && (
            <ul className="mt-4 border-t border-line-soft pt-3">
              {items.map((s) => (
                <li key={s.slug}>
                  <Link
                    href={`/product/${s.slug}`}
                    onClick={onClose}
                    className="block py-2.5 font-display text-[17px] font-bold uppercase text-ink transition-colors hover:text-red"
                  >
                    {s.title}
                  </Link>
                </li>
              ))}
            </ul>
          )}

          {term.trim().length >= 2 && items.length === 0 && (
            <p className="mt-4 border-t border-line-soft pt-4 font-sans text-[13px] text-ink-dim">
              Press Enter to search everything for “{term.trim()}”.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
