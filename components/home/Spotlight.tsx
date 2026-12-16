import Image from 'next/image';
import Link from 'next/link';

/** The spotlight film: the same cut in two codecs, plus its first frame. */
export type SpotlightVideo = {
  mp4: string;
  webm: string;
  /** The film's first frame, so the still and the loop start agree. */
  poster: string;
};

/**
 * Full-bleed product callout — the reference's "CYBERSUIT / Buy now" slide.
 *
 * Takes a real product, so the name and the link always agree with the
 * catalogue. Renders nothing when there is no product to feature, rather than
 * showing a photograph with a dead title over it.
 *
 * Pass `video` to run the spotlight film in the band instead of a still. The
 * title, the eyebrow and "Buy now" stay live DOM over it either way, so the
 * media never has to be re-cut when the featured product changes.
 */
export default function Spotlight({
  title,
  href,
  image,
  alt,
  eyebrow,
  video,
}: {
  title: string;
  href: string;
  image: string;
  alt: string;
  eyebrow?: string;
  video?: SpotlightVideo;
}) {
  return (
    <section className="relative isolate flex h-[440px] items-center justify-center overflow-hidden border-b border-line-soft bg-black lg:h-[540px]">
      {video ? (
        <>
          {/*
            The film. Decorative: everything it says is said again as text
            below it, so it is hidden from assistive tech.

            `motion-reduce:hidden` is a plain media query, resolved by the time
            the first frame is painted. A visitor who asks for reduced motion
            therefore never sees the loop at all — not even the single play
            that a mount-time check would let through.
          */}
          <video
            className="absolute inset-0 h-full w-full object-cover object-center opacity-70 motion-reduce:hidden"
            poster={video.poster}
            autoPlay
            loop
            muted
            playsInline
            preload="none"
            aria-hidden
          >
            <source src={video.webm} type="video/webm" />
            <source src={video.mp4} type="video/mp4" />
          </video>
          {/*
            The same band for a visitor who asked not to be moved: the film's
            own first frame, held still.
          */}
          <Image
            src={video.poster}
            alt={alt}
            fill
            sizes="100vw"
            className="hidden object-cover object-center opacity-70 motion-reduce:block"
          />
        </>
      ) : (
        <Image
          src={image}
          alt={alt}
          fill
          sizes="100vw"
          className="object-cover object-center opacity-70"
        />
      )}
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
