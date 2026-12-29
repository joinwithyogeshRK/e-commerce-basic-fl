import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '@/core/db/client';
import { homeSections } from '@/modules/platform/schema';
import {
  DEFAULT_SECTIONS,
  HOME_SECTION_CONFIG,
  HOME_SECTION_KINDS,
  listHomeSections,
  parseSection,
  seedHomeSections,
  homeSectionsConfigured,
} from '@/modules/platform/home-sections';
import { teardown } from '../helpers/db';

/**
 * Phase 1: the home page is a list of rows, and an empty list is not an
 * empty page.
 */

beforeEach(async () => {
  await getDb().delete(homeSections);
});

afterAll(async () => {
  await getDb().delete(homeSections);
  await teardown();
});

describe('an unconfigured store still has a home page', () => {
  it('falls back to the shipped arrangement when no rows exist', async () => {
    const sections = await listHomeSections();
    expect(sections).toHaveLength(DEFAULT_SECTIONS.length);
    expect(sections.map((s) => s.kind)).toEqual(DEFAULT_SECTIONS.map((s) => s.kind));
  });

  it('says it is unconfigured, so the admin can offer to take control', async () => {
    expect(await homeSectionsConfigured()).toBe(false);
    await seedHomeSections(null);
    expect(await homeSectionsConfigured()).toBe(true);
  });

  it('seeds the same arrangement it was falling back to', async () => {
    const before = await listHomeSections();
    const seeded = await seedHomeSections(null);
    expect(seeded.map((s) => s.kind)).toEqual(before.map((s) => s.kind));
    expect(seeded.map((s) => s.position)).toEqual(before.map((s) => s.position));
  });
});

describe('order and visibility', () => {
  it('returns sections in position order, not insertion order', async () => {
    await getDb()
      .insert(homeSections)
      .values([
        { kind: 'marquee', position: 2, config: { items: ['c'] } },
        { kind: 'reviews', position: 0, config: { title: 'a' } },
        { kind: 'style_pills', position: 1, config: { title: 'b' } },
      ]);

    const sections = await listHomeSections();
    expect(sections.map((s) => s.kind)).toEqual(['reviews', 'style_pills', 'marquee']);
  });

  it('hides a hidden section from the storefront but not from the admin', async () => {
    await getDb()
      .insert(homeSections)
      .values([
        { kind: 'reviews', position: 0, isVisible: true, config: { title: 'shown' } },
        { kind: 'marquee', position: 1, isVisible: false, config: { items: ['hidden'] } },
      ]);

    expect((await listHomeSections()).map((s) => s.kind)).toEqual(['reviews']);
    expect((await listHomeSections({ includeHidden: true })).map((s) => s.kind)).toEqual([
      'reviews',
      'marquee',
    ]);
  });

  it('refuses two sections in the same slot, so the page cannot shuffle', async () => {
    await getDb().insert(homeSections).values({ kind: 'reviews', position: 0, config: { title: 'a' } });
    await expect(
      getDb().insert(homeSections).values({ kind: 'marquee', position: 0, config: { items: ['b'] } })
    ).rejects.toThrow();
  });
});

describe('a malformed section costs its own band, not the page', () => {
  it('drops a row whose config does not fit its kind', async () => {
    await getDb()
      .insert(homeSections)
      .values([
        { kind: 'reviews', position: 0, config: { title: 'fine' } },
        // `items` is required and must not be empty.
        { kind: 'marquee', position: 1, config: { nonsense: true } },
        { kind: 'style_pills', position: 2, config: { title: 'also fine' } },
      ]);

    const sections = await listHomeSections();
    expect(sections.map((s) => s.kind)).toEqual(['reviews', 'style_pills']);
  });

  it('drops a row whose kind has no renderer', () => {
    expect(
      parseSection({ id: 'x', kind: 'not_a_kind', position: 0, isVisible: true, config: {} })
    ).toBeNull();
  });
});

describe('every kind is complete', () => {
  it('has a config schema for each kind the database allows', () => {
    for (const kind of HOME_SECTION_KINDS) {
      expect(HOME_SECTION_CONFIG[kind]).toBeDefined();
    }
  });

  it('ships a default whose config its own schema accepts', () => {
    for (const section of DEFAULT_SECTIONS) {
      const schema = HOME_SECTION_CONFIG[section.kind];
      expect(schema.safeParse(section.config).success).toBe(true);
    }
  });

  it('refuses a javascript: link anywhere a link is configurable', () => {
    expect(
      HOME_SECTION_CONFIG.promo_banner.safeParse({
        note: 'x',
        ctaLabel: 'y',
        ctaHref: 'javascript:alert(1)',
        image: '/a.jpg',
      }).success
    ).toBe(false);
  });
});
