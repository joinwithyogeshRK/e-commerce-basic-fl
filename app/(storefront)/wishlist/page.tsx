'use client';

import { useEffect, useState } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { Heart, Trash2 } from 'lucide-react';
import { ApiError, api } from '@/lib/api';
import { money } from '@/lib/format';
import { useToast } from '@/lib/toast';

type WishlistItem = {
  productId: string;
  slug: string;
  title: string;
  image: { url: string; alt: string } | null;
  minPrice: string | null;
  currency: string;
  /** Present when the product resolves to exactly one purchasable variant. */
  variantId?: string | null;
};

export default function WishlistPage() {
  const [items, setItems] = useState<WishlistItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { toast } = useToast();

  async function load() {
    try {
      const data = await api.get<{ items: WishlistItem[] }>('/wishlist');
      setItems(data.items);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not load your wishlist.');
    }
  }

  useEffect(() => {
    void load();
  }, []);

  async function removeItem(productId: string) {
    try {
      await api.del('/wishlist/items', { productId });
      setItems((prev) => prev?.filter((i) => i.productId !== productId) ?? null);
      toast('Removed from wishlist');
    } catch (e) {
      toast(e instanceof ApiError ? e.message : 'Could not remove that.', 'error');
    }
  }

  async function moveToCart(item: WishlistItem) {
    // Only safe when the product has one purchasable variant; anything with
    // options has to be chosen on the product page.
    if (!item.variantId) {
      toast('Choose a size or option first.', 'info');
      return;
    }
    try {
      await api.post('/wishlist/move-to-cart', {
        productId: item.productId,
        variantId: item.variantId,
        quantity: 1,
      });
      setItems((prev) => prev?.filter((i) => i.productId !== item.productId) ?? null);
      toast(`${item.title} moved to bag`);
    } catch (e) {
      toast(e instanceof ApiError ? e.message : 'Could not move that.', 'error');
    }
  }

  return (
    <>
      <header className="border-b border-line bg-black">
        <div className="shell py-10 lg:py-14">
          <p className="eyebrow mb-3">Saved</p>
          <h1 className="font-display text-d-sm font-bold uppercase text-ink-bright sm:text-d-lg">
            Wishlist
          </h1>
        </div>
      </header>

      <div className="shell py-10 lg:py-14">
        {error ? (
          <p className="border border-line bg-surface px-5 py-10 text-center font-sans text-[14px] text-ink-dim">
            {error}
          </p>
        ) : items === null ? (
          <div className="grid grid-cols-2 gap-x-3 gap-y-9 sm:grid-cols-3 xl:grid-cols-5">
            {[0, 1, 2, 3, 4].map((i) => (
              <div key={i} className="ratio-product animate-pulse bg-surface-2" />
            ))}
          </div>
        ) : items.length === 0 ? (
          <div className="flex flex-col items-center gap-5 py-16 text-center">
            <Heart size={36} strokeWidth={1.25} className="text-ink-faint" />
            <h2 className="font-display text-[22px] font-bold uppercase text-ink-bright">
              Nothing saved yet
            </h2>
            <p className="max-w-sm font-sans text-[14px] text-ink-dim">
              Tap the heart on any product to keep it here.
            </p>
            <Link href="/shop" className="btn-primary btn-sm">
              Shop everything
            </Link>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-x-3 gap-y-9 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
            {items.map((item) => (
              <article key={item.productId} className="group">
                <Link
                  href={`/product/${item.slug}`}
                  className="ratio-product relative block overflow-hidden bg-surface-2"
                >
                  {item.image?.url && (
                    <Image
                      src={item.image.url}
                      alt={item.image.alt || item.title}
                      fill
                      sizes="(max-width: 640px) 50vw, 20vw"
                      className="object-cover transition-transform duration-700 ease-silk group-hover:scale-[1.04]"
                    />
                  )}
                </Link>
                <h2 className="mt-3 truncate font-sans text-[13.5px] font-medium text-ink-bright">
                  <Link href={`/product/${item.slug}`} className="hover:text-red">
                    {item.title}
                  </Link>
                </h2>
                {item.minPrice && (
                  <p className="mt-1 font-display text-[16px] font-bold text-ink-bright">
                    {money(Number(item.minPrice), item.currency)}
                  </p>
                )}
                <div className="mt-2.5 flex gap-1.5">
                  <button
                    type="button"
                    onClick={() => moveToCart(item)}
                    className="btn-ghost btn-sm flex-1 text-[12px]"
                  >
                    Move to bag
                  </button>
                  <button
                    type="button"
                    onClick={() => removeItem(item.productId)}
                    aria-label={`Remove ${item.title}`}
                    className="flex h-9 w-9 shrink-0 items-center justify-center border border-line-bright text-ink-dim transition-colors hover:border-red hover:text-red"
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              </article>
            ))}
          </div>
        )}
      </div>
    </>
  );
}
