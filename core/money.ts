import { AppError } from './errors/app-error';

/**
 * Money is carried as an integer number of minor units (paise, cents) inside
 * a branded type, and persisted as Postgres `numeric(12,2)`.
 *
 * Floating point is never used for money anywhere in this codebase: 0.1 + 0.2
 * is not 0.3 in IEEE-754, and a marketplace that rounds tax across millions of
 * line items will not reconcile. `number` is safe here because JS integers are
 * exact to 2^53, which is ~90 trillion major units — far beyond any order.
 */

declare const brand: unique symbol;
export type Minor = number & { readonly [brand]: 'MinorUnits' };

export const SUPPORTED_CURRENCIES = ['INR', 'USD', 'EUR', 'GBP'] as const;
export type Currency = (typeof SUPPORTED_CURRENCIES)[number];

export function minor(value: number): Minor {
  if (!Number.isInteger(value)) {
    throw AppError.validation(`Monetary value must be an integer in minor units, got ${value}`);
  }
  if (!Number.isSafeInteger(value)) {
    throw AppError.validation('Monetary value exceeds safe integer range');
  }
  return value as Minor;
}

export const zero = minor(0);

export function add(...values: Minor[]): Minor {
  return minor(values.reduce((a, b) => a + b, 0));
}

export function subtract(a: Minor, b: Minor): Minor {
  return minor(a - b);
}

export function multiplyByQuantity(unit: Minor, quantity: number): Minor {
  if (!Number.isInteger(quantity) || quantity < 0) {
    throw AppError.validation('Quantity must be a non-negative integer');
  }
  return minor(unit * quantity);
}

/**
 * Percentage application with explicit half-up rounding.
 * Rounding is a business rule, so it is named and tested rather than implicit.
 */
export function percentOf(amount: Minor, basisPoints: number): Minor {
  if (!Number.isInteger(basisPoints) || basisPoints < 0) {
    throw AppError.validation('Basis points must be a non-negative integer');
  }
  return minor(Math.round((amount * basisPoints) / 10_000));
}

/** Postgres `numeric(12,2)` string -> minor units. */
export function fromNumericString(value: string): Minor {
  const [whole, frac = ''] = value.split('.');
  const cents = (frac + '00').slice(0, 2);
  const sign = whole.startsWith('-') ? -1 : 1;
  const abs = Math.abs(Number.parseInt(whole, 10)) * 100 + Number.parseInt(cents, 10);
  return minor(sign * abs);
}

/** Minor units -> Postgres `numeric(12,2)` string. */
export function toNumericString(value: Minor): string {
  const sign = value < 0 ? '-' : '';
  const abs = Math.abs(value);
  return `${sign}${Math.trunc(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

export function format(value: Minor, currency: Currency, locale = 'en-US'): string {
  return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(value / 100);
}

/**
 * Distributes an amount across n shares without losing or inventing units.
 * Used for order-level discounts that must be apportioned to line items for
 * tax and refund correctness.
 */
export function allocate(amount: Minor, weights: number[]): Minor[] {
  const total = weights.reduce((a, b) => a + b, 0);
  if (total <= 0) throw AppError.validation('Allocation weights must sum to a positive number');

  const shares = weights.map((w) => Math.floor((amount * w) / total));
  let remainder = amount - shares.reduce((a, b) => a + b, 0);

  // Hand the rounding remainder to the largest weights first, deterministically.
  const order = weights.map((w, i) => ({ w, i })).sort((a, b) => b.w - a.w || a.i - b.i);
  for (let k = 0; remainder > 0; k = (k + 1) % order.length, remainder--) {
    shares[order[k].i] += 1;
  }
  return shares.map(minor);
}
