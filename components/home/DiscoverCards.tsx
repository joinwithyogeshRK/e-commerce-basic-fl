import Image from 'next/image';
import Link from 'next/link';

export type DiscoverCard = { label: string; href: string; image: string };

/**
 * "Discover the latest" — four tall cards, 3:4, with the category name burned
 * across the lower third in a large script-adjacent display cut.
 *
 * The reference sets these labels as artwork baked into the image. Keeping
 * them as live text instead means they stay selectable, translatable and
 * legible to a screen reader, and the cards can be re-pointed without a
 * trip to Photoshop.
 */
export default function DiscoverCards({
  title,
  cards,
}: {
  title: string;
  cards: DiscoverCard[];
}) {
  if (cards.length === 0) return null;

  return (
    <section className="border-b border-line-soft bg-black py-16 lg:py-20">
      <div className="shell reveal">
        <h2 className="section-title mb-10">{title}</h2>

        {/* Column count follows the data: two curated collections should fill
            the row, not sit in the left half of a four-up grid. */}
        <div
          className="grid grid-cols-2 gap-3 lg:gap-4"
          style={{ gridTemplateColumns: `repeat(${Math.min(cards.length, 4)}, minmax(0, 1fr))` }}
        >
          {cards.map((c) => (
            <Link
              key={c.href + c.label}
              href={c.href}
              className="group relative isolate block aspect-[3/4] overflow-hidden bg-surface-2"
            >
              <Image
                src={c.image}
                alt=""
                fill
                sizes="(max-width: 1024px) 50vw, 25vw"
                className="object-cover opacity-80 transition-all duration-700 ease-silk group-hover:scale-[1.05] group-hover:opacity-100"
              />
              <div
                aria-hidden
                className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/10 to-transparent"
              />
              {/* Two-tone, split on the last word.
              
                  The reference sets these as "Compression" in a red script
                  over "TSHIRTS" in white block — the qualifier is the
                  flourish, the noun is the label. Splitting on the last word
                  reproduces that from live text without needing two fields
                  per card, and a single-word label simply renders as the
                  flourish alone, which is what their "Joggers" card does. */}
              <h3 className="absolute inset-x-0 bottom-0 p-5 leading-[0.88] drop-shadow-[0_2px_12px_rgba(0,0,0,0.85)]">
                {(() => {
                  const words = c.label.trim().split(/\s+/);
                  const noun = words.length > 1 ? words.pop()! : null;
                  return (
                    <>
                      <span className="block font-display text-[clamp(1.3rem,2.6vw,2.1rem)] font-bold italic text-red">
                        {words.join(' ')}
                      </span>
                      {noun && (
                        <span className="block font-display text-[clamp(1.15rem,2.2vw,1.75rem)] font-bold uppercase tracking-[0.02em] text-white">
                          {noun}
                        </span>
                      )}
                    </>
                  );
                })()}
              </h3>
            </Link>
          ))}
        </div>
      </div>
    </section>
  );
}
