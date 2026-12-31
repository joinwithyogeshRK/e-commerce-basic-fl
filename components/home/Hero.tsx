import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import { cachedStorefrontIdentity } from '@/modules/platform/storefront-identity';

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
export default async function Hero({
  eyebrow,
  headlineLead,
  headlineAccent,
  subhead,
  note,
  ctaLabel,
  ctaHref,
}: {
  eyebrow?: string;
  /** The plain half of the headline. */
  headlineLead: string;
  /** The highlighted half, drawn with the marker treatment. */
  headlineAccent?: string;
  subhead?: string;
  note?: string;
  ctaLabel?: string;
  ctaHref?: string;
}) {
  // Only read when the band has not been given its own eyebrow — the usual
  // case, where the shop's own name is the right thing to show.
  const shopName = eyebrow ? null : (await cachedStorefrontIdentity()).name;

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
          {eyebrow ?? shopName}
        </p>

        <h1 className="font-display text-[clamp(2.75rem,9vw,5.6rem)] font-bold uppercase leading-[0.95] tracking-[0.015em] text-white">
          {headlineLead}
          {headlineAccent && (
            <>
              {' '}
              <span className="marked">{headlineAccent}</span>
            </>
          )}
          <span className="text-red">.</span>
        </h1>

        {subhead && (
          <p className="mt-7 font-display text-[clamp(1rem,2.4vw,1.35rem)] font-bold text-ink-bright">
            {subhead}
          </p>
        )}
        {note && <p className="mt-1.5 font-sans text-[14px] text-ink-dim">{note}</p>}

        <Link href={ctaHref ?? '/shop'} className="btn-ghost mt-9">
          {ctaLabel ?? 'Shop the range'}
          <ArrowRight size={16} strokeWidth={2.25} />
        </Link>
      </div>
    </section>
  );
}
