import { describe, expect, it } from 'vitest';
import { parseQuery } from '@/modules/catalog/page-data';

/**
 * One bad parameter must not discard the good ones.
 *
 * The regression: `parseQuery` fell back to `parse({})` whenever any field
 * failed, so a link carrying `?category=men&type=top` — where `top` is not
 * one of the four product types — threw the category away too and rendered
 * the whole catalogue. The nav shipped exactly that link, and the filter
 * rail still showed a filter, so the page looked filtered and was not.
 */
describe('a listing URL with one bad parameter', () => {
  it('keeps the filters that are valid', () => {
    const q = parseQuery({ category: 'men', type: 'top' });
    expect(q.category).toBe('men');
    // The invalid one is dropped, not honoured and not fatal.
    expect(q.type).toBeUndefined();
  });

  it('keeps sort and price when the type is nonsense', () => {
    const q = parseQuery({
      category: 'women',
      type: 'not-a-type',
      sort: 'price_asc',
      minPrice: '500',
    });
    expect(q).toMatchObject({ category: 'women', sort: 'price_asc' });
    expect(q.minPrice).toBeTruthy();
  });

  it('drops only the offending key when several are wrong', () => {
    const q = parseQuery({ category: 'men', type: 'top', sort: 'by-vibes' });
    expect(q.category).toBe('men');
    expect(q.type).toBeUndefined();
    // An unparseable sort falls to the schema's own default rather than
    // taking the category with it.
    expect(q.sort).toBe('newest');
  });

  it('still parses a clean query unchanged', () => {
    const q = parseQuery({ category: 'men', type: 'apparel', sort: 'price_desc' });
    expect(q).toMatchObject({ category: 'men', type: 'apparel', sort: 'price_desc' });
  });

  it('survives a query that is entirely rubbish', () => {
    const q = parseQuery({ type: 'x', sort: 'y', limit: 'z' });
    expect(q.limit).toBeGreaterThan(0);
    expect(q.sort).toBe('newest');
  });

  it('lets an override win over the URL, as the home page relies on', () => {
    const q = parseQuery({ category: 'men', type: 'top' }, { limit: 5, sort: 'newest' });
    expect(q).toMatchObject({ category: 'men', limit: 5, sort: 'newest' });
  });
});
