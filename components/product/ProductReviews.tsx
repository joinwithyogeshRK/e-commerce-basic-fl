import Link from 'next/link';
import Stars from '@/components/shop/Stars';
import { listProductReviews } from '@/modules/platform/review-reader';

/**
 * One product's reviews: score, distribution, and the most recent few.
 *
 * ── What it does when there is nothing ─────────────────────────────────────
 * Says so. The reference shows "5.00 out of 5, based on 1 review" with a bar
 * chart; a product nobody has reviewed gets an invitation instead of an empty
 * chart, because five bars all reading zero looks like a broken widget rather
 * than an honest absence.
 *
 * There is no average printed for a product with no reviews, and no
 * placeholder score anywhere. The storefront this replaced advertised a 4.8
 * average on a shop that had never collected a review; that is the specific
 * thing this panel exists not to do.
 *
 * ── Why "Write a review" is a link and not a form ──────────────────────────
 * Submitting needs an authenticated customer, an order to attach the review
 * to, and moderation before it is published — none of which exists yet. A
 * button that opened a form and then failed would be worse than one that
 * explains the rule, so it points at the orders page, which is where a real
 * review would begin.
 */
export default async function ProductReviews({
  productId,
  productTitle,
}: {
  productId: string;
  productTitle: string;
}) {
  const { items, average, total, distribution } = await listProductReviews(productId);

  return (
    <section className="reveal border-t border-line py-14 lg:py-20">
      <div className="shell">
        <h2 className="section-title">Customer reviews</h2>

        {total === 0 ? (
          <div className="mx-auto mt-8 max-w-md text-center">
            <p className="font-sans text-[14px] text-ink-dim">
              No reviews for {productTitle} yet. If you have bought it, yours
              would be the first.
            </p>
            <Link href="/account/orders" className="btn-ghost btn-sm mt-6">
              Review a purchase
            </Link>
          </div>
        ) : (
          <>
            <div className="mt-9 grid gap-10 lg:grid-cols-[auto_1fr_auto] lg:items-center lg:gap-14">
              {/* The score */}
              <div className="text-center lg:text-left">
                <Stars value={average} size={20} showCount={false} />
                <p className="mt-2 font-display text-[28px] font-bold leading-none text-ink-bright">
                  {average.toFixed(2)}
                  <span className="font-sans text-[14px] font-normal text-ink-dim">
                    {' '}
                    out of 5
                  </span>
                </p>
                <p className="mt-1 font-sans text-[12.5px] text-ink-dim">
                  Based on {total} review{total === 1 ? '' : 's'}
                </p>
              </div>

              {/* The distribution */}
              <ul className="space-y-1.5">
                {([5, 4, 3, 2, 1] as const).map((rating) => {
                  const n = distribution[rating];
                  // Percentages are of the total, so the bars always sum to
                  // the whole — a bar scaled to the largest bucket instead
                  // would make one review look like unanimous praise.
                  const pct = total === 0 ? 0 : Math.round((n / total) * 100);
                  return (
                    <li key={rating} className="flex items-center gap-3">
                      <span className="w-16 shrink-0">
                        <Stars value={rating} size={11} showCount={false} />
                      </span>
                      <span
                        className="h-2.5 flex-1 overflow-hidden rounded-pill bg-surface-3"
                        role="presentation"
                      >
                        <span
                          className="block h-full rounded-pill bg-amber transition-[width] duration-700 ease-silk"
                          style={{ width: `${pct}%` }}
                        />
                      </span>
                      <span className="w-6 shrink-0 text-right font-sans text-[12px] tabular-nums text-ink-dim">
                        {n}
                      </span>
                    </li>
                  );
                })}
              </ul>

              <Link href="/account/orders" className="btn-primary justify-self-center">
                Write a review
              </Link>
            </div>

            <ul className="mt-12 divide-y divide-line-soft border-t border-line-soft">
              {items.map((r) => (
                <li key={r.id} className="py-6">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <Stars value={r.rating} size={13} showCount={false} />
                    <time
                      dateTime={r.createdAt}
                      className="font-sans text-[12px] text-ink-faint"
                    >
                      {new Date(r.createdAt).toLocaleDateString('en-IN', {
                        day: '2-digit',
                        month: '2-digit',
                        year: 'numeric',
                      })}
                    </time>
                  </div>

                  <p className="mt-2.5 flex flex-wrap items-center gap-2">
                    <span className="font-sans text-[13px] text-ink-bright">{r.author}</span>
                    {r.verified && (
                      <span className="rounded-sm bg-amber px-1.5 py-0.5 font-sans text-[10.5px] font-semibold uppercase tracking-wide text-black">
                        Verified
                      </span>
                    )}
                  </p>

                  {r.body && (
                    <p className="mt-2 font-sans text-[13.5px] leading-relaxed text-ink">
                      {r.body}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </section>
  );
}
