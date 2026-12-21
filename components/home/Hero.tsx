import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import { site } from '@/lib/site';

/**
 * Opening statement.
 *
 * Type on black, no image — the reference opens the same way, and it is the
 * right call: a condensed grotesque at ~90px carries more weight on an empty
 * ground than it does fighting a photograph. Imagery arrives one section
 * later, full-bleed, where it has room.
 *
 * The red full stop is the one place red appears without a price behind it.
 */
export default function Hero() {
  return (
    <section className="relative isolate overflow-hidden border-b border-line-soft bg-black">
      {/* Two swells rather than one, offset and different sizes, so the
          light reads as ambient rather than as a spotlight aimed at the
          middle of the headline. */}
      <div
        aria-hidden
        className="bloom bloom-amber left-[12%] top-[-18%] h-[420px] w-[420px]"
      />
      <div
        aria-hidden
        className="bloom bloom-red right-[8%] bottom-[-26%] h-[380px] w-[520px] opacity-40"
      />

      <div className="above-bloom shell flex min-h-[420px] flex-col items-center justify-center py-20 text-center lg:min-h-[460px]">
        <p className="mb-6 font-sans text-[12px] uppercase tracking-wide3 text-ink-dim">
          {site.name}
        </p>

        <h1 className="font-display text-[clamp(2.75rem,9vw,5.6rem)] font-bold uppercase leading-[0.95] tracking-[0.015em] text-white">
          Built to be <span className="marked">worn hard</span>
          <span className="text-red">.</span>
        </h1>

        <p className="mt-7 font-display text-[clamp(1rem,2.4vw,1.35rem)] font-bold text-ink-bright">
          Engineered fabrics · Considered fit · Short runs
        </p>
        <p className="mt-1.5 font-sans text-[14px] text-ink-dim">
          Made to outlast the season you bought it in.
        </p>

        <Link
          href="/shop"
          className="btn-ghost mt-9"
        >
          Shop the range
          <ArrowRight size={16} strokeWidth={2.25} />
        </Link>
      </div>
    </section>
  );
}
