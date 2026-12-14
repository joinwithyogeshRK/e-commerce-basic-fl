'use client';

import Image from 'next/image';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Check, Heart, Loader2, X } from 'lucide-react';
import { useCart, useMisc } from '@/lib/store';
import { money } from '@/lib/format';

/**
 * Saved items.
 *
 * Products, not variants — saving a dress does not commit to a size. Moving
 * one into the bag therefore either resolves a single option-less variant
 * automatically, or sends the customer to the product page to choose. The
 * server refuses to guess either way; this page just reflects that.
 */

type WishlistItem = {
  productId: string;
  productSlug: string;
  productTitle: string;
  image: { url: string; alt: string | null } | null;
  price: { from: string | null; to: string | null; compareAt: string | null; currency: string };
  available: boolean;
  issue: string | null;
  requiresVariantSelection: boolean;
  defaultVariantId: string | null;
  inCart: boolean;
  savedAt: string;
};

export default function WishlistPage() {
  const [items, setItems] = useState<WishlistItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const { refresh } = useCart();
  const { toast } = useMisc();

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/v1/wishlist');
      const payload = await res.json().catch(() => null);
      if (!res.ok) {
        setError(payload?.error?.message ?? 'Saved items could not be loaded.');
        return;
      }
      setItems((payload?.data?.items ?? []) as WishlistItem[]);
      setError(null);
    } catch {
      setError('Network error — saved items could not be loaded.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function removeItem(productId: string) {
    setBusyId(productId);
    try {
      const res = await fetch('/api/v1/wishlist/items', {
        method: 'DELETE',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ productId }),
      });
      const payload = await res.json().catch(() => null);
      if (res.ok) setItems((payload?.data?.items ?? []) as WishlistItem[]);
    } finally {
      setBusyId(null);
    }
  }

  async function moveToBag(item: WishlistItem) {
    setBusyId(item.productId);
    setError(null);
    // One key for this move; a retry of it is absorbed rather than adding
    // the item a second time.
    const operationKey = globalThis.crypto?.randomUUID?.() ?? `move-${Date.now().toString(36)}`;
    try {
      const res = await fetch('/api/v1/wishlist/move-to-cart', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          productId: item.productId,
          variantId: item.defaultVariantId,
          quantity: 1,
          operationKey,
        }),
      });
      const payload = await res.json().catch(() => null);

      if (!res.ok) {
        setError(payload?.error?.message ?? 'That could not be added to your bag.');
        return;
      }

      setItems((payload?.data?.items ?? []) as WishlistItem[]);
      await refresh();
      toast(`${item.productTitle} added to bag`);
    } catch {
      setError('Network error — nothing was added.');
    } finally {
      setBusyId(null);
    }
  }

  const priceLabel = (item: WishlistItem) => {
    const { from, to, currency } = item.price;
    if (!from) return null;
    const low = money(Number(from), currency);
    if (to && to !== from) return `${low} – ${money(Number(to), currency)}`;
    return low;
  };

  if (loading) {
    return (
      <div className="shell py-20">
        <div className="flex items-center gap-2.5 text-[14px] text-ink-muted">
          <Loader2 size={16} className="animate-spin" /> Loading saved items…
        </div>
      </div>
    );
  }

  return (
    <div className="shell py-10">
      <header className="flex flex-wrap items-end justify-between gap-4 border-b border-line pb-6">
        <div>
          <p className="eyebrow">Saved</p>
          <h1 className="mt-2 font-display text-[clamp(1.9rem,4vw,2.8rem)] font-semibold tracking-tight">
            Saved items
          </h1>
          <p className="mt-2 text-[13px] text-ink-muted">
            {items.length} piece{items.length === 1 ? '' : 's'}
          </p>
        </div>
        <Link href="/shop" className="btn-secondary btn-sm">
          Continue shopping
        </Link>
      </header>

      {error && (
        <p role="alert" className="mt-5 rounded-xl border border-sale/30 bg-sale/5 px-4 py-3 text-[13px] text-sale">
          {error}
        </p>
      )}

      {items.length === 0 ? (
        <div className="card mt-8 flex flex-col items-center gap-3 px-6 py-24 text-center">
          <Heart size={22} className="text-ink-muted" />
          <p className="font-display text-[22px]">Nothing saved yet</p>
          <p className="max-w-[380px] text-[13.5px] text-ink-muted">
            Tap the heart on any piece to keep it here. Saved items follow you between devices
            once you sign in.
          </p>
          <Link href="/shop" className="btn-primary mt-3">
            Browse the shop
          </Link>
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-x-4 gap-y-9 pt-8 md:grid-cols-3 xl:grid-cols-4">
          {items.map((item) => {
            const busy = busyId === item.productId;
            const onSale =
              item.price.compareAt &&
              item.price.from &&
              Number(item.price.compareAt) > Number(item.price.from);

            return (
              <article key={item.productId} className={`group ${busy ? 'opacity-50' : ''}`}>
                <div className="relative overflow-hidden rounded-2xl border border-line bg-surface">
                  <Link href={`/product/${item.productSlug}`} className="block">
                    <div className="relative aspect-[4/5]">
                      {item.image && (
                        <Image
                          src={item.image.url}
                          alt={item.image.alt ?? item.productTitle}
                          fill
                          sizes="(max-width:640px) 50vw, (max-width:1024px) 33vw, 25vw"
                          className={`object-contain p-5 transition-transform duration-700 ease-silk group-hover:scale-[1.04] ${
                            item.available ? '' : 'grayscale'
                          }`}
                        />
                      )}
                    </div>
                  </Link>

                  <button
                    aria-label={`Remove ${item.productTitle} from saved items`}
                    disabled={busy}
                    onClick={() => removeItem(item.productId)}
                    className="absolute right-2.5 top-2.5 rounded-full bg-paper/85 p-2 text-ink-muted backdrop-blur transition-colors hover:text-sale"
                  >
                    <X size={15} />
                  </button>

                  {!item.available && (
                    <span className="absolute left-3 top-3 rounded-full bg-ink px-2.5 py-1 text-[10px] font-medium uppercase tracking-wide2 text-paper">
                      Unavailable
                    </span>
                  )}
                </div>

                <div className="mt-3">
                  <Link
                    href={`/product/${item.productSlug}`}
                    className="block truncate text-[14px] font-medium hover:underline"
                  >
                    {item.productTitle}
                  </Link>

                  <p className="mt-1.5 flex items-baseline gap-2 text-[14px]">
                    <span className={onSale ? 'text-sale' : ''}>{priceLabel(item)}</span>
                    {onSale && (
                      <span className="text-[12px] text-ink-muted line-through">
                        {money(Number(item.price.compareAt), item.price.currency)}
                      </span>
                    )}
                  </p>

                  {item.issue && (
                    <p className="mt-1.5 inline-flex items-center gap-1.5 text-[11.5px] text-sale">
                      <AlertTriangle size={12} /> {item.issue}
                    </p>
                  )}

                  <div className="mt-3">
                    {!item.available ? (
                      <button disabled className="btn-secondary btn-sm w-full cursor-not-allowed opacity-50">
                        Unavailable
                      </button>
                    ) : item.inCart ? (
                      <Link href="/cart" className="btn-secondary btn-sm w-full justify-center">
                        <Check size={13} /> In your bag
                      </Link>
                    ) : item.requiresVariantSelection ? (
                      // The product has real choices. Sending the customer to
                      // pick is the only honest option — the server will not
                      // choose a size for them.
                      <Link
                        href={`/product/${item.productSlug}`}
                        className="btn-secondary btn-sm w-full justify-center"
                      >
                        Choose options
                      </Link>
                    ) : (
                      <button
                        disabled={busy}
                        onClick={() => moveToBag(item)}
                        className="btn-primary btn-sm w-full justify-center"
                      >
                        {busy ? 'Adding…' : 'Move to bag'}
                      </button>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
