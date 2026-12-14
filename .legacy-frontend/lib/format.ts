/**
 * Price formatting.
 *
 * `currency` is a parameter rather than a constant because the catalogue
 * stores a currency per product. Formatting an amount with the wrong symbol
 * is not a cosmetic bug — it misstates the price. The default keeps the
 * existing storefront (and the cart, which predates the catalogue) rendering
 * exactly as before; the catalogue pages pass the product's own currency.
 */
export const money = (n: number, currency = 'USD') =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(n);

export const moneyShort = (n: number, currency = 'USD') =>
  new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency,
    maximumFractionDigits: Number.isInteger(n) ? 0 : 2,
  }).format(n);

export const dateLong = (iso: string) =>
  new Date(iso).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });

export const dateShort = (iso: string) =>
  new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

export const timeShort = (iso: string) =>
  new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

export function orderNumber(seedDate = new Date()) {
  const d = seedDate;
  const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(
    d.getDate()
  ).padStart(2, '0')}`;
  const rand = Math.floor(1000 + Math.random() * 9000);
  return `AO-${stamp}-${rand}`;
}

export const titleCase = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
