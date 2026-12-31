import { describe, expect, it } from 'vitest';
import {
  orderStatusEnum,
  paymentStatusEnum,
  fulfillmentStatusEnum,
  returnStatusEnum,
} from '@/modules/orders/schema';
import {
  DELIVERY_WORDS,
  ORDER_STAGE,
  PAYMENT_WORDS,
  RETURN_WORDS,
  words,
} from '@/lib/admin-words';

/**
 * Every state the database can hold must have a word for it.
 *
 * ── The failure this prevents ──────────────────────────────────────────────
 * The admin screens show the shop's wording for each enum value and fall
 * back to the raw identifier when a value has no entry. That fallback is
 * deliberate — a missing word must never blank the cell — but it means an
 * omission is invisible until the day an order actually reaches that state,
 * at which point the person running the shop reads `partially_shipped` and
 * has to guess. Adding a value to an enum and forgetting to name it is a
 * one-line change in a schema file nowhere near these screens, which is
 * exactly the kind of omission a test has to catch instead of a reviewer.
 *
 * The enum is the source of truth; this asserts the vocabulary keeps up
 * with it, in both directions — an entry for a value that no longer exists
 * is dead weight that outlives whoever knew why it was there.
 */

const cases = [
  { name: 'order stage', values: orderStatusEnum.enumValues, table: ORDER_STAGE },
  { name: 'payment', values: paymentStatusEnum.enumValues, table: PAYMENT_WORDS },
  { name: 'delivery', values: fulfillmentStatusEnum.enumValues, table: DELIVERY_WORDS },
  { name: 'return', values: returnStatusEnum.enumValues, table: RETURN_WORDS },
];

describe.each(cases)('$name', ({ values, table }) => {
  it('names every value the database can store', () => {
    expect([...values].sort()).toEqual(Object.keys(table).sort());
  });

  it('never shows a bare identifier', () => {
    for (const value of values) {
      expect(table[value], value).toBeTruthy();
      expect(table[value], value).not.toMatch(/_/);
    }
  });

  it('reads as something a person would say, not a column value', () => {
    for (const value of values) {
      // A label identical to the enum key is a placeholder, not a translation
      // — except where the enum already happens to be the plain word.
      const label = table[value];
      expect(label[0], `${value} -> ${label}`).toBe(label[0].toUpperCase());
    }
  });
});

describe('the lookup itself', () => {
  it('shows a dash rather than nothing when a state is absent', () => {
    // An unpaid order has no delivery state at all; the cell must still say
    // something, because an empty cell reads as a page that failed to load.
    expect(words(DELIVERY_WORDS, null)).toBe('—');
    expect(words(DELIVERY_WORDS, undefined)).toBe('—');
    expect(words(DELIVERY_WORDS, '')).toBe('—');
  });

  it('falls back to a readable form for a value it has never seen', () => {
    expect(words(ORDER_STAGE, 'some_new_state')).toBe('some new state');
  });

  it('returns the shop word when it has one', () => {
    expect(words(PAYMENT_WORDS, 'unpaid')).toBe('Not paid');
    expect(words(ORDER_STAGE, 'confirmed')).toBe('Paid');
  });
});
