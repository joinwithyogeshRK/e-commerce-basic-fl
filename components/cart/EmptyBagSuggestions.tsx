'use client';

import { useEffect, useState } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { api } from '@/lib/api';
import { money } from '@/lib/format';

/**
 * What to show somebody whose bag is empty.
 *
 * An empty bag used to be a full screen of black holding an icon and a
 * sentence. It is a page people land on often — from the header, after
 * clearing, after an order — and it was the emptiest thing on the site.
 *
 * So it offers something to look at. These are the newest live products,
 * fetched from the public catalogue endpoint; the cart page is a client
 * component and cannot read the database itself.
 *
 * Renders nothing at all while loading or on failure. A grid of grey
 * rectangles beneath "your bag is empty" is worse than the sentence alone,
 * and a shop with no products should say so through the main message rather
 * than through a broken-looking strip.
 */

type ApiCard = {
  id: string;
  slug: string;
  title: string;
  price: { from: string | null; currency: string; onSale: boolean };
  image: { url: string; alt: string | null } | null;
};

export default function EmptyBagSuggestions() {
  const [items, setItems] = useState<ApiCard[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .get<{ items: ApiCard[] }>('/catalog/products?limit=4&sort=newest')
      .then((r) => {
        if (!cancelled) setItems(r.items);
      })
      .catch(() => {
        // Suggestions are a courtesy. If the catalogue cannot be reached the
        // page still does its job, so this stays silent rather than putting
        // an error under an unrelated heading.
        if (!cancelled) setItems([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (!items || items.length === 0) return null;

  return (
    <section className="w-full border-t border-line pt-10">
      <h2 className="text-center font-display text-[13px] font-bold uppercase tracking-[0.18em] text-ink-dim">
        New in
      </h2>

      <ul className="mt-6 grid grid-cols-2 gap-x-5 gap-y-8 lg:grid-cols-4">
        {items.map((p) => (
          <li key={p.id}>
            <Link href={`/product/${p.slug}`} className="group block text-left">
              <div className="relative overflow-hidden rounded-2xl bg-surface-2">
                <div className="ratio-product relative">
                  {p.image && (
                    <Image
                      src={p.image.url}
                      alt={p.image.alt ?? p.title}
                      fill
                      sizes="(max-width: 1024px) 50vw, 20vw"
                      className="object-cover transition-transform duration-700 ease-silk group-hover:scale-[1.04]"
                    />
                  )}
                </div>
              </div>
              <p className="mt-3 truncate font-sans text-[13.5px] text-ink transition-colors group-hover:text-red">
                {p.title}
              </p>
              {p.price.from && (
                <p className="mt-1 font-display text-[14px] font-bold tabular-nums text-ink-bright">
                  {money(Number(p.price.from), p.price.currency)}
                </p>
              )}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
