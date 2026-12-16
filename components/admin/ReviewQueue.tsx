'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { Check, ShieldCheck, X } from 'lucide-react';
import { ApiError, api } from '@/lib/api';
import { useToast } from '@/lib/toast';

export type QueueReview = {
  id: string;
  rating: number;
  title: string | null;
  body: string | null;
  status: string;
  productTitle: string;
  productSlug: string;
  authorName: string;
  verified: boolean;
  createdAt: string;
};

/**
 * The moderation queue.
 *
 * Shows the review as written. There is no edit control, because a shop that
 * can rewrite its own reviews does not have reviews — the only decision here
 * is whether the words are shown.
 */
export default function ReviewQueue({
  reviews,
  counts,
  canModerate,
}: {
  reviews: QueueReview[];
  counts: Record<string, number>;
  canModerate: boolean;
}) {
  const router = useRouter();
  const { toast } = useToast();
  const [busy, setBusy] = useState<string | null>(null);

  async function decide(id: string, decision: 'published' | 'rejected') {
    setBusy(id);
    try {
      await api.post(`/admin/reviews/${id}`, { decision });
      toast(decision === 'published' ? 'Review published.' : 'Review rejected.', 'ok');
      router.refresh();
    } catch (e) {
      toast(e instanceof ApiError ? e.message : 'Could not update that review.', 'error');
    } finally {
      setBusy(null);
    }
  }

  const pending = counts.pending ?? 0;

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="eyebrow">Catalogue</p>
          <h1 className="mt-2 font-display text-[clamp(1.8rem,3.6vw,2.4rem)] font-semibold tracking-tight">
            Reviews
          </h1>
          <p className="mt-2 max-w-2xl text-[13px] leading-relaxed text-ink-muted">
            The storefront shows published reviews only, so nothing here reaches a customer until
            somebody decides it should. Ratings count toward the average the same way.
          </p>
        </div>
        <div className="flex gap-2 text-[12px]">
          <span className="rounded-full border border-clay/40 bg-clay/5 px-3.5 py-2 text-clay">
            {pending} pending
          </span>
          <span className="rounded-full border border-line px-3.5 py-2 text-ink-muted">
            {counts.published ?? 0} published
          </span>
        </div>
      </div>

      {reviews.length === 0 ? (
        <div className="mt-8 rounded-2xl border border-line px-5 py-16 text-center text-[13px] text-ink-muted">
          No reviews have been written yet. The storefront&rsquo;s review wall stays hidden until
          there are real ones — it does not show an invented average.
        </div>
      ) : (
        <ul className="mt-7 space-y-3">
          {reviews.map((r) => (
            <li key={r.id} className="rounded-2xl border border-line p-5">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <span className="font-display text-[15px] font-semibold tabular-nums">
                      {r.rating}/5
                    </span>
                    <Link
                      href={`/product/${r.productSlug}`}
                      className="text-[13px] font-medium hover:underline"
                    >
                      {r.productTitle}
                    </Link>
                    {r.verified && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-forest/10 px-2 py-0.5 text-[11px] text-forest">
                        <ShieldCheck size={11} /> verified purchase
                      </span>
                    )}
                    <span
                      className={`rounded-full px-2 py-0.5 text-[11px] ${
                        r.status === 'published'
                          ? 'bg-forest/10 text-forest'
                          : r.status === 'rejected'
                            ? 'bg-sale/10 text-sale'
                            : 'bg-clay/15 text-clay'
                      }`}
                    >
                      {r.status}
                    </span>
                  </div>

                  {r.title && <p className="mt-2.5 text-[14px] font-medium">{r.title}</p>}
                  {r.body && (
                    <p className="mt-1.5 max-w-2xl text-[13px] leading-relaxed text-ink-muted">
                      {r.body}
                    </p>
                  )}

                  <p className="mt-2.5 text-[12px] text-ink-muted">
                    {r.authorName} ·{' '}
                    {new Date(r.createdAt).toLocaleDateString('en-IN', {
                      day: '2-digit',
                      month: 'short',
                      year: 'numeric',
                    })}
                  </p>
                </div>

                {canModerate && (
                  <div className="flex shrink-0 gap-2">
                    <button
                      type="button"
                      disabled={busy === r.id || r.status === 'published'}
                      onClick={() => void decide(r.id, 'published')}
                      className="btn-secondary btn-sm"
                    >
                      <Check size={14} /> Publish
                    </button>
                    <button
                      type="button"
                      disabled={busy === r.id || r.status === 'rejected'}
                      onClick={() => void decide(r.id, 'rejected')}
                      className="btn-ghost btn-sm"
                    >
                      <X size={14} /> Reject
                    </button>
                  </div>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
