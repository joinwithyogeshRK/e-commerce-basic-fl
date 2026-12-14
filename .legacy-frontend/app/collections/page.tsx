import type { Metadata } from 'next';
import Image from 'next/image';
import Link from 'next/link';
import { listActiveCollections } from '@/modules/catalog/repository';

export const metadata: Metadata = {
  title: 'Collections',
  description: 'Edits and groupings from the Atlas & Oak catalogue.',
  alternates: { canonical: '/collections' },
};

export default async function CollectionsPage() {
  const collections = await listActiveCollections();

  return (
    <div className="shell py-10">
      <header className="border-b border-line pb-6">
        <p className="eyebrow">Edits</p>
        <h1 className="mt-2 font-display text-[clamp(1.9rem,4vw,2.8rem)] font-semibold tracking-tight">
          Collections
        </h1>
        <p className="mt-2 text-[13px] text-ink-muted">
          {collections.length} edit{collections.length === 1 ? '' : 's'}
        </p>
      </header>

      {collections.length === 0 ? (
        <div className="card mt-10 flex flex-col items-center gap-3 px-6 py-20 text-center">
          <p className="font-display text-[22px]">No collections are live yet</p>
          <Link href="/shop" className="btn-primary mt-2">Browse the shop</Link>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-6 pt-8 md:grid-cols-2 lg:grid-cols-3">
          {collections.map((c) => (
            <Link
              key={c.slug}
              href={`/collections/${c.slug}`}
              className="group block overflow-hidden rounded-2xl border border-line bg-surface"
            >
              <div className="relative aspect-[4/3] bg-ink/[0.03]">
                {c.heroImageUrl && (
                  <Image
                    src={c.heroImageUrl}
                    alt={c.title}
                    fill
                    sizes="(max-width:768px) 100vw, 33vw"
                    className="object-cover transition-transform duration-700 ease-silk group-hover:scale-[1.04]"
                  />
                )}
              </div>
              <div className="p-5">
                <p className="text-[15px] font-medium group-hover:underline">{c.title}</p>
                {c.description && (
                  <p className="mt-1.5 line-clamp-2 text-[13px] text-ink-muted">{c.description}</p>
                )}
                <p className="mt-3 text-[12px] text-ink-muted">
                  {Number(c.productCount)} piece{Number(c.productCount) === 1 ? '' : 's'}
                </p>
              </div>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
