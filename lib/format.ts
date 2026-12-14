/**
 * Display formatting. Presentation only — never arithmetic.
 *
 * Money is integer minor units everywhere upstream (`core/money.ts`). By the
 * time a value reaches here it is already a decided major-unit amount; this
 * file only decides how it is spelled. The currency code always comes from
 * the data, never from a constant, so the store reads correctly in whatever
 * currency the catalogue is actually priced in.
 */

const formatters = new Map<string, Intl.NumberFormat>();

function formatter(currency: string, maximumFractionDigits: number) {
  const key = `${currency}:${maximumFractionDigits}`;
  let f = formatters.get(key);
  if (!f) {
    f = new Intl.NumberFormat(currency === 'INR' ? 'en-IN' : 'en-US', {
      style: 'currency',
      currency,
      minimumFractionDigits: maximumFractionDigits,
      maximumFractionDigits,
    });
    formatters.set(key, f);
  }
  return f;
}

/** `money(1199, 'INR')` -> "₹1,199.00". Falls back to the raw number if the
 *  currency code is one Intl does not know, rather than throwing at render. */
export function money(value: number, currency = 'INR'): string {
  if (!Number.isFinite(value)) return '—';
  try {
    return formatter(currency, 2).format(value);
  } catch {
    return `${currency} ${value.toFixed(2)}`;
  }
}

/** Same, with no decimals — for large display prices where ".00" is noise. */
export function moneyShort(value: number, currency = 'INR'): string {
  if (!Number.isFinite(value)) return '—';
  try {
    return formatter(currency, 0).format(value);
  } catch {
    return `${currency} ${Math.round(value)}`;
  }
}

/** A price range collapses to a single value when both ends match. */
export function priceRange(
  min: number | null,
  max: number | null,
  currency = 'INR'
): string {
  if (min == null) return '—';
  if (max == null || max === min) return money(min, currency);
  return `${money(min, currency)} – ${money(max, currency)}`;
}

/** Whole-percent discount, floored. Returns null when there is no real saving,
 *  so a card never renders a "0% OFF" flag. */
export function discountPercent(price: number, compareAt: number | null): number | null {
  if (!compareAt || compareAt <= price) return null;
  const pct = Math.floor(((compareAt - price) / compareAt) * 100);
  return pct > 0 ? pct : null;
}

const DATE = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
const TIME = new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit' });

export function dateShort(value: string | number | Date): string {
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? '—' : DATE.format(d);
}

export function timeShort(value: string | number | Date): string {
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? '—' : TIME.format(d);
}
