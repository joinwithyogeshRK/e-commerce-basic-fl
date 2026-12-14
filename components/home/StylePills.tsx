import Link from 'next/link';

/**
 * Closing shortcut band — outlined pills over the collections that exist.
 *
 * The reference calls this "Find your style" and hard-codes four product
 * types. Here it is driven by `collections`, so it stays true as the
 * catalogue changes and disappears entirely if nothing is curated yet.
 */
export default function StylePills({
  collections,
}: {
  collections: { slug: string; title: string; productCount: number }[];
}) {
  const live = collections.filter((c) => c.productCount > 0);
  if (live.length === 0) return null;

  return (
    <section className="border-t border-line bg-black py-16 lg:py-24">
      <div className="shell text-center">
        <h2 className="font-display text-d-sm font-bold uppercase text-ink-bright sm:text-d-lg">
          Find your fit
        </h2>
        <div className="mt-9 flex flex-wrap items-center justify-center gap-3">
          {live.map((c) => (
            <Link
              key={c.slug}
              href={`/collections/${c.slug}`}
              className="rounded-full border border-line-bright px-6 py-3 font-display text-[14px] font-bold uppercase tracking-[0.06em] text-ink-bright transition-all duration-300 ease-silk hover:border-white hover:bg-white hover:text-black"
            >
              {c.title}
            </Link>
          ))}
          <Link
            href="/shop"
            className="rounded-full border border-red bg-red/10 px-6 py-3 font-display text-[14px] font-bold uppercase tracking-[0.06em] text-red transition-colors hover:bg-red hover:text-white"
          >
            Everything
          </Link>
        </div>
      </div>
    </section>
  );
}
