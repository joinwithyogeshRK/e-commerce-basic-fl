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
export default function Editorial() {
  return (
    <section className="shell reveal py-16 lg:py-28">
      <div className="grid gap-10 lg:grid-cols-[0.9fr_1.1fr] lg:items-center lg:gap-16">
        <div>
          <p className="eyebrow mb-4">The difference is in the details</p>
          <h2 className="font-display text-d-sm font-bold uppercase leading-[0.92] text-ink-bright sm:text-d-lg">
            Room to move.
            <br />
            Space to be<span className="text-red">.</span>
          </h2>
          <p className="mt-6 max-w-md font-sans text-[14.5px] leading-relaxed text-ink-dim">
            Relaxed through the shoulder, clean at the hem, cut so the garment
            moves before you have to think about it. Every piece is made in a
            short run and checked by hand before it ships.
          </p>
          <Link href="/shop" className="btn-ghost mt-8">
            See the range
            <ArrowRight size={16} strokeWidth={2.25} />
          </Link>
        </div>

        <div className="grid grid-cols-2 gap-3 lg:gap-4">
          <div className="relative aspect-[4/5] overflow-hidden bg-surface-2">
            <Image
              src="/products/rack.png"
              alt="A rail of ATLASCO outerwear"
              fill
              sizes="(max-width: 1024px) 50vw, 30vw"
              className="object-cover"
            />
          </div>
          {/* Offset so the pair reads as a composition, not a two-up grid. */}
          <div className="relative aspect-[4/5] translate-y-8 overflow-hidden bg-surface-2 lg:translate-y-12">
            <Image
              src="/hero/fabric/fabric-black.webp"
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
