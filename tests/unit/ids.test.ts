import { describe, expect, it } from 'vitest';
import { orderNumber, publicId, uuidv7, uuidv7Timestamp } from '@/core/ids';

describe('identifiers', () => {
  it('generates RFC 9562 version 7 UUIDs', () => {
    const id = uuidv7();
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('embeds the generation timestamp', () => {
    const now = Date.now();
    expect(Math.abs(uuidv7Timestamp(uuidv7(now)) - now)).toBeLessThan(2);
  });

  it('sorts lexicographically in creation order — the point of v7', () => {
    const ids = [uuidv7(1_700_000_000_000), uuidv7(1_700_000_001_000), uuidv7(1_700_000_002_000)];
    expect([...ids].sort()).toEqual(ids);
  });

  it('does not collide across a large batch', () => {
    const ids = new Set(Array.from({ length: 20_000 }, () => uuidv7()));
    expect(ids.size).toBe(20_000);
  });

  it('produces URL-safe public identifiers', () => {
    const id = publicId('ord');
    expect(id.startsWith('ord_')).toBe(true);
    expect(id).toMatch(/^[\w-]+$/);
  });

  it('produces order numbers in the documented format', () => {
    expect(orderNumber(new Date('2026-03-04T00:00:00Z'))).toMatch(/^AO-20260304-[0-9A-F]{6}$/);
  });
});
