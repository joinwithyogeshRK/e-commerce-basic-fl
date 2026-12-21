import Image from 'next/image';
import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import { bundleTiers, features } from '@/lib/site';

export type BandCard = {
  label: string;
  href: string;
  image: string;
  from: string | null;
};

/**
 * The band the reference builds its homepage around: an oversized left
 * headline, pricing tiles on the right, and a row of tall category cards
 * beneath a small "start here" label.
 *
 * The tiles carry a bundle price ("any 2 for X"). No promotion engine exists
 * here, so `features.bundleOffers` gates *them* and nothing else — the
 * headline, the copy and the five cards render either way. The section keeps
 * its shape; it just does not quote a price the checkout would refuse to
 * honour.
 */
export default function CategoryBand({ cards }: { cards: BandCard[] }) {
  if (cards.length === 0) return null;
  const showTiers = features.bundleOffers && bundleTiers.length > 0;

  return (
    <section className="relative isolate overflow-hidden border-b border-line-soft bg-black py-16 lg:py-20">
      <div
        aria-hidden
        className="bloom bloom-amber left-[-6%] top-[6%] h-[460px] w-[460px] opacity-40"
      />
      <div className="above-bloom shell reveal">
        <div className="grid gap-10 lg:grid-cols-[1fr_auto] lg:items-end lg:gap-16">
          <div>
            <p className="eyebrow-red mb-4 flex items-center gap-2">
              <span className="h-1.5 w-1.5 rounded-full bg-red" aria-hidden />
              The range
            </p>
            <h2 className="font-display text-[clamp(2.25rem,5.5vw,4rem)] font-bold uppercase leading-[0.9] tracking-[-0.015em] text-white">
              The more you train,
              <br />
              the harder it works
            </h2>
            <p className="mt-5 max-w-md font-sans text-[14px] leading-relaxed text-ink-dim">
              Tees, joggers, compression and outerwear. Every style, every colour,
              every size in the one place.
            </p>
          </div>

          {showTiers && (
            <div className="flex gap-3">
              {bundleTiers.map((t) => (
                <div
                  key={t.label}
                  className={[
                    'relative w-[255px] px-4 pb-4 pt-[18px]',
                    t.best ? 'bg-white text-black' : 'bg-[#0D0D0D] text-white',
                  ].join(' ')}
                >
                  {t.best && (
                    <span className="absolute -top-[22px] left-0 flag">Best value</span>
                  )}
                  <p
                    className={[
                      'font-sans text-[11px] uppercase tracking-label',
                      t.best ? 'text-black/60' : 'text-ink-dim',
                    ].join(' ')}
                  >
                    {t.label}
                  </p>
                  <p className="mt-1.5 font-display text-[38px] font-bold leading-none">
                    {t.total}
                  </p>
                  <p
                    className={[
                      'mt-1.5 font-sans text-[12.5px]',
                      t.best ? 'text-black/60' : 'text-ink-dim',
                    ].join(' ')}
                  >
                    {t.each}
                  </p>
                </div>
              ))}
            </div>
          )}
        </div>

        <p className="mb-5 mt-12 font-sans text-[11px] uppercase tracking-wide3 text-ink-dim">
          Start here
        </p>

        {/* Scrolls horizontally on small screens — tall cards do not usefully
            stack. Flex rather than a fixed column count above that, because
            the catalogue decides how many categories are live and three cards
            should fill the row rather than leave two dead columns. */}
        <div className="no-scrollbar -mx-4 flex gap-3 overflow-x-auto px-4 sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0">
          {cards.map((c) => (
            <Link
              key={c.href}
              href={c.href}
              className="group relative isolate block h-[360px] w-[232px] shrink-0 overflow-hidden bg-surface-2 sm:min-w-[200px] sm:flex-1"
            >
              <Image
                src={c.image}
                alt=""
                fill
                sizes="232px"
                className="object-cover opacity-75 transition-all duration-700 ease-silk group-hover:scale-[1.05] group-hover:opacity-100"
              />
              <div
                aria-hidden
                className="absolute inset-0 bg-gradient-to-t from-black via-black/20 to-transparent"
              />
              <div className="absolute inset-x-0 bottom-0 p-4">
                <h3 className="font-display text-[17px] font-bold uppercase leading-tight text-white">
                  {c.label}
                </h3>
                {c.from && (
                  <p className="mt-1 font-sans text-[12px] text-ink-dim">from {c.from}</p>
                )}
              </div>
              <span
                aria-hidden
                className="absolute bottom-0 left-0 h-[3px] w-0 bg-red transition-all duration-500 ease-silk group-hover:w-full"
              />
            </Link>
          ))}
        </div>

        <div className="mt-8">
          <Link href="/shop" className="btn-primary">
            Shop all wear
            <ArrowRight size={16} strokeWidth={2.25} />
          </Link>
        </div>
      </div>
    </section>
  );
}
