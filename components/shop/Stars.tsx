import { Star } from 'lucide-react';

/**
 * A star rating, rendered from a real average.
 *
 * It takes no default: a caller with nothing to show must not call it. That
 * is deliberate — the previous storefront printed "4.8 average, 2,418 verified
 * reviews" on a store that had never collected one.
 */
export default function Stars({
  value,
  count,
  size = 13,
  showCount = true,
}: {
  value: number;
  count?: number;
  size?: number;
  showCount?: boolean;
}) {
  const rounded = Math.round(value * 2) / 2;

  return (
    <div className="flex items-center gap-1.5">
      <div
        className="flex items-center gap-0.5"
        role="img"
        aria-label={`${value.toFixed(1)} out of 5`}
      >
        {[1, 2, 3, 4, 5].map((i) => {
          const filled = rounded >= i;
          const half = !filled && rounded >= i - 0.5;
          return (
            <span key={i} className="relative inline-flex">
              <Star size={size} strokeWidth={1.5} className="text-line-bright" />
              {(filled || half) && (
                <span
                  className="absolute inset-0 overflow-hidden"
                  style={{ width: half ? '50%' : '100%' }}
                >
                  <Star size={size} strokeWidth={1.5} className="fill-star text-star" />
                </span>
              )}
            </span>
          );
        })}
      </div>
      {showCount && count !== undefined && (
        <span className="font-sans text-[12px] text-ink-dim">
          {count} review{count === 1 ? '' : 's'}
        </span>
      )}
    </div>
  );
}
