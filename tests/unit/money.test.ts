import { describe, expect, it } from 'vitest';
import {
  add,
  allocate,
  fromNumericString,
  format,
  minor,
  multiplyByQuantity,
  percentOf,
  subtract,
  toNumericString,
} from '@/core/money';

describe('money', () => {
  it('rejects non-integer minor units', () => {
    expect(() => minor(10.5)).toThrow();
    expect(() => minor(Number.MAX_SAFE_INTEGER + 2)).toThrow();
  });

  it('is immune to the floating point error that breaks naive totals', () => {
    // 0.1 + 0.2 !== 0.3 in IEEE-754; in minor units it is exact.
    expect(add(minor(10), minor(20))).toBe(30);
    const hundredPaise = Array.from({ length: 10 }, () => minor(10));
    expect(add(...hundredPaise)).toBe(100);
  });

  it('round-trips through the Postgres numeric representation', () => {
    const cases: Array<[number, string]> = [
      [0, '0.00'],
      [5, '0.05'],
      [199900, '1999.00'],
      [123456789, '1234567.89'],
      [-2550, '-25.50'],
    ];
    for (const [m, s] of cases) {
      expect(toNumericString(minor(m))).toBe(s);
      expect(fromNumericString(s)).toBe(m);
    }
  });

  it('applies percentages with explicit half-up rounding', () => {
    expect(percentOf(minor(10000), 800)).toBe(800); // 8% of 100.00
    expect(percentOf(minor(333), 800)).toBe(27); // 26.64 -> 27
    expect(percentOf(minor(0), 800)).toBe(0);
  });

  it('multiplies by quantity without drift', () => {
    expect(multiplyByQuantity(minor(199900), 3)).toBe(599700);
    expect(() => multiplyByQuantity(minor(100), -1)).toThrow();
    expect(() => multiplyByQuantity(minor(100), 1.5)).toThrow();
  });

  it('allocates a discount without losing or inventing a single unit', () => {
    // 100 across three equal lines cannot divide evenly.
    const shares = allocate(minor(100), [1, 1, 1]);
    expect(add(...shares)).toBe(100);
    expect(shares).toEqual([34, 33, 33]);
  });

  it('allocates proportionally by line value', () => {
    const shares = allocate(minor(1000), [7000, 2000, 1000]);
    expect(add(...shares)).toBe(1000);
    expect(shares[0]).toBeGreaterThan(shares[1]);
  });

  it('is deterministic for the same inputs', () => {
    const a = allocate(minor(97), [5, 3, 2]);
    const b = allocate(minor(97), [5, 3, 2]);
    expect(a).toEqual(b);
  });

  it('formats for display without being used for arithmetic', () => {
    expect(format(minor(199900), 'INR', 'en-IN')).toContain('1,999');
  });

  it('subtracts to exact zero', () => {
    expect(subtract(minor(431784), minor(431784))).toBe(0);
  });
});
