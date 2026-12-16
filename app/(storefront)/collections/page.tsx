import type { Metadata } from 'next';
import Image from 'next/image';
import Link from 'next/link';
import { listActiveCollections } from '@/modules/catalog/repository';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Collections',
  description: 'Curated groupings from across the store.',
};

export default async function CollectionsPage() {
  const collections = await listActiveCollections();
  // A collection with nothing in it is a dead end for a shopper.
  const live = collections.filter((c) => Number(c.productCount) > 0);

  return (
    <>
      <header className="border-b border-line bg-black">
        <div className="shell py-12 lg:py-16">
          <p className="eyebrow mb-3">Curated</p>
          <h1 className="font-display text-d-sm font-bold uppercase text-ink-bright sm:text-d-lg">
            Collections
          </h1>
        </div>
      </header>

      <div className="shell py-10 lg:py-14">
        {live.length === 0 ? (
          <div className="border border-line bg-surface px-6 py-20 text-center">
            <p className="font-display text-[22px] font-bold uppercase text-ink-bright">
              No collections yet
            </p>
            <p className="mx-auto mt-3 max-w-sm font-sans text-[13.5px] text-ink-dim">
              Nothing has been curated into a collection. Everything in the store is
              still browsable.
            </p>
            <Link href="/shop" className="btn-primary btn-sm mt-7">
              Shop everything
            </Link>
          </div>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 lg:gap-5">
            {live.map((c) => (
              <Link
                key={c.slug}
                href={`/collections/${c.slug}`}
                className="group relative isolate block aspect-[4/3] overflow-hidden bg-surface-2"
              >
                {c.heroImageUrl ? (
                  <Image
                    src={c.heroImageUrl}
                    alt=""
                    fill
                    sizes="(max-width: 1024px) 100vw, 33vw"
                    className="object-cover opacity-70 transition-all duration-700 ease-silk group-hover:scale-105 group-hover:opacity-95"
                  />
                ) : (
                  <div className="absolute inset-0 bg-surface-2" />
                )}
                <div
                  aria-hidden
                  className="absolute inset-0 bg-gradient-to-t from-black via-black/35 to-transparent"
                />
                <div className="absolute inset-x-0 bottom-0 p-6">
                  <h2 className="font-display text-[28px] font-bold uppercase leading-none text-white">
                    {c.title}
                  </h2>
                  <p className="mt-2 font-sans text-[12px] uppercase tracking-label text-ink-dim">
                    {Number(c.productCount)} pieces
                  </p>
                </div>
                <span
                  aria-hidden
                  className="absolute bottom-0 left-0 h-[3px] w-0 bg-red transition-all duration-500 ease-silk group-hover:w-full"
                />
              </Link>
            ))}
          </div>
        )}
      </div>
    </>
  );
}
