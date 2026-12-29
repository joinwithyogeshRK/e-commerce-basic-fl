import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '@/core/db/client';
import { homeSections } from '@/modules/platform/schema';
import {
  DEFAULT_SECTIONS,
  HOME_SECTION_CONFIG,
  HOME_SECTION_KINDS,
  createHomeSection,
  deleteHomeSection,
  listHomeSections,
  parseSection,
  reorderHomeSections,
  updateHomeSection,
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

describe('editing the arrangement', () => {
  it('appends a new section after the last one', async () => {
    await seedHomeSections(null);
    const before = await listHomeSections({ includeHidden: true });

    const added = await createHomeSection(
      { kind: 'marquee', config: { items: ['new'] } },
      null
    );

    expect(added.position).toBe(before.length);
    const after = await listHomeSections({ includeHidden: true });
    expect(after[after.length - 1].id).toBe(added.id);
  });

  /**
   * The regression this guards: positions are UNIQUE, so appending at
   * `count` collides with an existing row the moment anything has been
   * deleted. `max + 1` does not.
   */
  it('appends cleanly after a section has been deleted from the middle', async () => {
    await seedHomeSections(null);
    const sections = await listHomeSections({ includeHidden: true });
    await deleteHomeSection(sections[3].id);

    await expect(
      createHomeSection({ kind: 'marquee', config: { items: ['after a gap'] } }, null)
    ).resolves.toBeTruthy();
  });

  it('refuses a config that does not fit the kind', async () => {
    await expect(
      createHomeSection({ kind: 'marquee', config: { items: [] } }, null)
    ).rejects.toThrow();
  });

  it('updates a config and reads it back parsed', async () => {
    const created = await createHomeSection(
      { kind: 'reviews', config: { title: 'Before' } },
      null
    );
    const updated = await updateHomeSection(created.id, { config: { title: 'After' } }, null);
    expect(updated?.config).toMatchObject({ title: 'After' });
  });

  it('refuses an update whose config does not fit the stored kind', async () => {
    const created = await createHomeSection({ kind: 'reviews', config: { title: 'x' } }, null);
    await expect(
      updateHomeSection(created.id, { config: { items: ['wrong kind'] } }, null)
    ).rejects.toThrow();
  });

  it('hides and shows without touching the config', async () => {
    const created = await createHomeSection({ kind: 'reviews', config: { title: 'x' } }, null);
    const hidden = await updateHomeSection(created.id, { isVisible: false }, null);
    expect(hidden?.isVisible).toBe(false);
    expect(hidden?.config).toMatchObject({ title: 'x' });
  });

  it('returns null for a section that is not there', async () => {
    expect(
      await updateHomeSection('00000000-0000-4000-8000-000000000000', { isVisible: true }, null)
    ).toBeNull();
  });
});

describe('reordering', () => {
  /**
   * Swapping two adjacent sections is the case that breaks a naive
   * implementation: writing the new positions directly puts two rows in one
   * slot the instant the first UPDATE lands, and UNIQUE refuses it.
   */
  it('swaps two adjacent sections', async () => {
    await seedHomeSections(null);
    const before = await listHomeSections({ includeHidden: true });
    const ids = before.map((s) => s.id);
    [ids[0], ids[1]] = [ids[1], ids[0]];

    const after = await reorderHomeSections(ids, null);
    expect(after.map((s) => s.id)).toEqual(ids);
    expect(after[0].kind).toBe(before[1].kind);
    expect(after[1].kind).toBe(before[0].kind);
  });

  it('reverses the whole page', async () => {
    await seedHomeSections(null);
    const before = await listHomeSections({ includeHidden: true });
    const reversed = [...before].reverse().map((s) => s.id);

    const after = await reorderHomeSections(reversed, null);
    expect(after.map((s) => s.id)).toEqual(reversed);
    // Positions are still 0..n-1 with no gaps, so the next append is safe.
    expect(after.map((s) => s.position)).toEqual(after.map((_, i) => i));
  });
});
