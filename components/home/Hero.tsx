import Image from 'next/image';
import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import { site } from '@/lib/site';

/**
 * Opening statement.
 *
 * One oversized condensed line with a red full stop — the reference's
 * signature device, and the only place red appears without a price attached.
 * The image sits behind at low luminance so the type carries the contrast
 * rather than competing with it.
 */
export default function Hero() {
  return (
    <section className="relative isolate flex min-h-[76vh] items-center overflow-hidden bg-black lg:min-h-[86vh]">
      <Image
        src="/hero/models/model-male.webp"
        alt=""
        fill
        priority
        sizes="100vw"
        className="object-cover object-[50%_30%] opacity-45"
      />
      {/* Two gradients, not one: a vertical wash to seat the type and a
          bottom fade so the section hands off to the next without a seam. */}
      <div
        aria-hidden
        className="absolute inset-0 bg-gradient-to-b from-black/85 via-black/55 to-black"
      />

      <div className="shell relative z-10 py-24 text-center lg:py-32">
        <p className="eyebrow-red mb-5 flex items-center justify-center gap-2">
          <span className="h-1.5 w-1.5 rounded-full bg-red" aria-hidden />
          {site.name}
        </p>

        <h1 className="mx-auto max-w-5xl font-display text-[clamp(2.75rem,10vw,7.5rem)] font-bold uppercase leading-[0.88] tracking-[-0.015em] text-white">
          Built to be
          <br />
          worn hard<span className="text-red">.</span>
        </h1>

        <p className="mx-auto mt-7 max-w-xl font-sans text-[15px] leading-relaxed text-ink">
          Engineered fabrics, considered fit, finished properly. Made in short runs
          and meant to outlast the season you bought it in.
        </p>

        <div className="mt-10 flex flex-wrap items-center justify-center gap-3">
          <Link href="/shop" className="btn-primary">
            Shop everything
            <ArrowRight size={17} strokeWidth={2.25} />
          </Link>
          <Link href="/shop?sort=newest" className="btn-ghost">
            New arrivals
          </Link>
        </div>
      </div>
    </section>
  );
}
