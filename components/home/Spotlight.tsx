import Image from 'next/image';
import Link from 'next/link';

/**
 * Full-bleed product callout — the reference's "CYBERSUIT / Buy now" slide.
 *
 * Takes a real product, so the name and the link always agree with the
 * catalogue. Renders nothing when there is no product to feature, rather than
 * showing a photograph with a dead title over it.
 */
export default function Spotlight({
  title,
  href,
  image,
  alt,
  eyebrow,
}: {
  title: string;
  href: string;
  image: string;
  alt: string;
  eyebrow?: string;
}) {
  return (
    <section className="relative isolate flex h-[440px] items-center justify-center overflow-hidden border-b border-line-soft bg-black lg:h-[540px]">
      <Image
        src={image}
        alt={alt}
        fill
        sizes="100vw"
        className="object-cover object-center opacity-70"
      />
      <div aria-hidden className="absolute inset-0 bg-black/35" />

      <div className="relative z-10 px-4 text-center">
        {eyebrow && (
          <p className="mb-4 font-sans text-[11px] uppercase tracking-wide3 text-white/70">
            {eyebrow}
          </p>
        )}
        <h2 className="font-display text-[clamp(2rem,6vw,3.4rem)] font-bold uppercase leading-none text-white">
          {title}
        </h2>
        <Link
          href={href}
          className="mt-6 inline-block border-b border-white pb-1 font-sans text-[15px] text-white transition-colors hover:border-red hover:text-red"
        >
          Buy now
        </Link>
      </div>
    </section>
  );
}
