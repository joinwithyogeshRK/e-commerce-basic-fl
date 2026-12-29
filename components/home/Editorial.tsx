import Image from 'next/image';
import Link from 'next/link';
import { ArrowRight } from 'lucide-react';

/**
 * Editorial band — a wide headline against a staggered image pair.
 *
 * The copy here is about design intent (silhouette, fabric, finish), not
 * verifiable operational claims. The reference site's equivalent section
 * carries "280 GSM", "made in our own factory" and "worn by 100,000+" — each
 * of which is a fact about that business. Numbers like those belong here only
 * once someone at ATLASCO can stand behind them; until then the section says
 * what the clothes are, which is true by construction.
 */
export default function Editorial({
  eyebrow,
  headline,
  body,
  ctaLabel,
  ctaHref,
  imageA,
  imageB,
}: {
  eyebrow?: string;
  headline: string;
  body?: string;
  ctaLabel?: string;
  ctaHref?: string;
  imageA?: string;
  imageB?: string;
}) {
  return (
    <section className="shell reveal py-16 lg:py-28">
      <div className="grid gap-10 lg:grid-cols-[0.9fr_1.1fr] lg:items-center lg:gap-16">
        <div>
          <p className="eyebrow mb-4">{eyebrow ?? 'The difference is in the details'}</p>
          {/* Split on the sentence break so a two-line headline keeps its
              shape without the editor having to type markup. */}
          <h2 className="font-display text-d-sm font-bold uppercase leading-[0.92] text-ink-bright sm:text-d-lg">
            {headline
              .replace(/\.$/, '')
              .split(/(?<=\.)\s+/)
              .map((part, i, all) => (
                <span key={i}>
                  {part}
                  {i < all.length - 1 && <br />}
                </span>
              ))}
            <span className="text-red">.</span>
          </h2>
          {body && (
            <p className="mt-6 max-w-md font-sans text-[14.5px] leading-relaxed text-ink-dim">
              {body}
            </p>
          )}
          <Link href={ctaHref ?? '/shop'} className="btn-ghost mt-8">
            {ctaLabel ?? 'See the range'}
            <ArrowRight size={16} strokeWidth={2.25} />
          </Link>
        </div>

        <div className="grid grid-cols-2 gap-3 lg:gap-4">
          <div className="relative aspect-[4/5] overflow-hidden bg-surface-2">
            <Image
              src={imageA ?? '/products/rack.png'}
              alt="A rail of ATLASCO outerwear"
              fill
              sizes="(max-width: 1024px) 50vw, 30vw"
              className="object-cover"
            />
          </div>
          {/* Offset so the pair reads as a composition, not a two-up grid. */}
          <div className="relative aspect-[4/5] translate-y-8 overflow-hidden bg-surface-2 lg:translate-y-12">
            <Image
              src={imageB ?? '/hero/fabric/fabric-black.webp'}
              alt="Close detail of a brushed loopback fabric"
              fill
              sizes="(max-width: 1024px) 50vw, 30vw"
              className="object-cover"
            />
          </div>
        </div>
      </div>
    </section>
  );
}
