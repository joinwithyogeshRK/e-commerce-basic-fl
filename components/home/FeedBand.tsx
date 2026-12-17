import Image from 'next/image';
import { feed } from '@/lib/site';

/**
 * Closing image band — tall 9:16 tiles, the reference's "On the feed".
 *
 * Theirs is a live social embed with view counts; this is a static gallery,
 * because there is no connected account and a fake follower number is the
 * kind of small lie this rebuild exists to remove. Swap it for a real embed
 * once the accounts in `lib/site.ts` are filled in.
 */
export default function FeedBand({ title }: { title: string }) {
  // `feed` is a literal tuple, so its emptiness is known at compile time —
  // nothing to guard at runtime.
  return (
    <section className="border-b border-line-soft bg-black py-16 lg:py-20">
      <div className="shell reveal">
        <h2 className="section-title mb-10">{title}</h2>
      </div>

      {/* Full-bleed and scrollable: the row is meant to run off the edge. */}
      <div className="no-scrollbar flex gap-3 overflow-x-auto px-4 sm:px-8 lg:px-14">
        {feed.map((f) => (
          <div
            key={f.src}
            className="relative aspect-[9/16] w-[205px] shrink-0 overflow-hidden bg-surface-2 lg:w-[250px]"
          >
            <Image
              src={f.src}
              alt={f.alt}
              fill
              sizes="250px"
              className="object-cover transition-transform duration-700 ease-silk hover:scale-[1.04]"
            />
          </div>
        ))}
      </div>
    </section>
  );
}
