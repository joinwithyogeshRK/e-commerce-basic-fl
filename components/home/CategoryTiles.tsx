import Image from 'next/image';
import Link from 'next/link';

export type Tile = {
  slug: string;
  name: string;
  productCount: number;
  image: string;
};

/**
 * Category tiles — tall images with the name burned into the lower edge.
 *
 * The count comes from the category tree, so a tile cannot advertise a
 * section that turns out to be empty; a category with nothing in it is
 * filtered out before it reaches here.
 */
export default function CategoryTiles({ tiles }: { tiles: Tile[] }) {
  const live = tiles.filter((t) => t.productCount > 0);
  if (live.length === 0) return null;

  return (
    <section className="py-16 lg:py-24">
      <div className="shell">
        <h2 className="section-title mb-10">Shop by category</h2>
      </div>

      <div className="shell grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
        {live.map((t) => (
          <Link
            key={t.slug}
            href={`/category/${t.slug}`}
            className="group relative isolate block aspect-[3/4] overflow-hidden bg-surface-2"
          >
            <Image
              src={t.image}
              alt=""
              fill
              sizes="(max-width: 1024px) 50vw, 25vw"
              className="object-cover opacity-80 transition-all duration-700 ease-silk group-hover:scale-[1.05] group-hover:opacity-100"
            />
            <div
              aria-hidden
              className="absolute inset-0 bg-gradient-to-t from-black via-black/25 to-transparent"
            />
            <div className="absolute inset-x-0 bottom-0 p-5">
              <h3 className="font-display text-[26px] font-bold uppercase leading-none text-white lg:text-[32px]">
                {t.name}
              </h3>
              <p className="mt-1.5 font-sans text-[12px] uppercase tracking-label text-ink-dim">
                {t.productCount} {t.productCount === 1 ? 'piece' : 'pieces'}
              </p>
            </div>
            {/* Red underline that draws in on hover — the one motion flourish
                on this section, tied to the brand's accent. */}
            <span
              aria-hidden
              className="absolute bottom-0 left-0 h-[3px] w-0 bg-red transition-all duration-500 ease-silk group-hover:w-full"
            />
          </Link>
        ))}
      </div>
    </section>
  );
}
