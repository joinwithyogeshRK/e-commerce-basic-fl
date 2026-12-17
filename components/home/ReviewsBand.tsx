import { listRecentReviews } from '@/modules/platform/review-reader';
import { features } from '@/lib/site';
import Stars from '@/components/shop/Stars';

/**
 * "Words on the street" — the reference's review wall.
 *
 * Theirs reads "★★★★★ from 5814 reviews" above five quotes. Ours reads from
 * the database, and when the database has nothing it renders nothing. That is
 * the whole difference: the previous storefront printed "4.8 average, 2,418
 * verified reviews" on a store that had never collected one, which is a
 * specific factual claim about reviews that did not exist.
 *
 * `features.reviews` is the switch. Turn it on when a review service is
 * actually collecting; the layout is already here waiting.
 */
export default async function ReviewsBand({ title }: { title: string }) {
  if (!features.reviews) return null;

  const { items, average, total } = await listRecentReviews(5);
  if (items.length === 0) return null;

  return (
    <section className="border-b border-line-soft bg-black py-16 lg:py-20">
      <div className="shell reveal">
        <h2 className="section-title">{title}</h2>

        <div className="mt-5 flex flex-col items-center gap-2">
          <Stars value={average} size={18} showCount={false} />
          <p className="font-sans text-[13px] text-ink-dim">
            from {total.toLocaleString()} review{total === 1 ? '' : 's'}
          </p>
        </div>

        <div className="mt-11 grid grid-cols-2 gap-x-6 gap-y-10 sm:grid-cols-3 lg:grid-cols-5">
          {items.map((r) => (
            <figure key={r.id} className="text-center">
              <Stars value={r.rating} size={13} showCount={false} />
              <blockquote className="mt-3 font-sans text-[13.5px] leading-relaxed text-ink">
                {r.body}
              </blockquote>
              <figcaption className="mt-3 font-sans text-[12px] text-ink-faint">
                {r.author}
              </figcaption>
            </figure>
          ))}
        </div>
      </div>
    </section>
  );
}
