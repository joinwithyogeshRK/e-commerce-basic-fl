import Image from 'next/image';
import Link from 'next/link';
import { ArrowRight } from 'lucide-react';

/**
 * Full-bleed image band with a one-line callout above it.
 *
 * The reference uses this slot to carry an offer ("+ ₹50 off when you pay
 * online"). That is a payment-method discount, which needs a promotion engine
 * and a payment provider — neither exists — so the slot carries a statement
 * about the clothes instead. Same furniture, nothing owed.
 */
export default function PromoBanner({
  note,
  cta,
  href,
  image,
  alt,
}: {
  note: string;
  cta: string;
  href: string;
  image: string;
  alt: string;
}) {
  return (
    <section className="border-b border-line-soft bg-black">
      <div className="shell reveal flex flex-wrap items-center justify-between gap-5 py-7">
        <p className="font-sans text-[14px] text-ink-dim">{note}</p>
        <Link href={href} className="btn-primary">
          {cta}
          <ArrowRight size={16} strokeWidth={2.25} />
        </Link>
      </div>

      <div className="reveal-media relative h-[320px] w-full overflow-hidden sm:h-[420px] lg:h-[520px]">
        <Image
          src={image}
          alt={alt}
          fill
          sizes="100vw"
          className="object-cover object-center"
        />
        {/* A touch of darkening at the edges so the band seats against the
            black sections above and below instead of floating. */}
        <div
          aria-hidden
          className="absolute inset-0 bg-gradient-to-b from-black/45 via-transparent to-black/55"
        />
      </div>
    </section>
  );
}
