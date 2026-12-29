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
import { listProductCardsBySlugs } from '@/modules/catalog/repository';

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

describe('choosing what goes in a section', () => {
  it('accepts an explicit list of category tiles', async () => {
    const section = await createHomeSection(
      {
        kind: 'category_band',
        config: {
          eyebrow: 'Shop by',
          tiles: [
            { categorySlug: 'mens-training', label: 'Men Training', image: '/a.jpg' },
            { categorySlug: 'womens-knitwear' },
          ],
        },
      },
      null
    );
    expect(section.config).toMatchObject({
      tiles: [
        { categorySlug: 'mens-training', label: 'Men Training', image: '/a.jpg' },
        { categorySlug: 'womens-knitwear' },
      ],
    });
  });

  it('keeps hand-picked products in the order they were picked', async () => {
    const picked = ['oak-linen-shirt', 'lambswool-scarf', 'anchor-jogger'];
    const section = await createHomeSection(
      {
        kind: 'product_grid',
        config: {
          title: 'Picked by us',
          ctaLabel: 'See more',
          ctaHref: '/shop',
          source: 'manual',
          productSlugs: picked,
          limit: 5,
        },
      },
      null
    );
    // Order is the merchandising decision; a Set or an IN query would lose it.
    expect((section.config as { productSlugs: string[] }).productSlugs).toEqual(picked);
  });

  it('pins a grid to one collection', async () => {
    const section = await createHomeSection(
      {
        kind: 'product_grid',
        config: {
          title: 'Winter',
          ctaLabel: 'All of it',
          ctaHref: '/collections/winter-essentials',
          source: 'collection',
          collectionSlug: 'winter-essentials',
          limit: 4,
        },
      },
      null
    );
    expect(section.config).toMatchObject({ source: 'collection', collectionSlug: 'winter-essentials' });
  });

  it('pins the spotlight to one product', async () => {
    const section = await createHomeSection(
      { kind: 'spotlight', config: { eyebrow: 'In focus', productSlug: 'oak-linen-shirt' } },
      null
    );
    expect(section.config).toMatchObject({ productSlug: 'oak-linen-shirt' });
  });

  it('refuses more picks than the grid can draw', async () => {
    await expect(
      createHomeSection(
        {
          kind: 'product_grid',
          config: {
            title: 'Too many',
            ctaLabel: 'x',
            ctaHref: '/shop',
            source: 'manual',
            productSlugs: Array.from({ length: 13 }, (_, i) => `p-${i}`),
          },
        },
        null
      )
    ).rejects.toThrow();
  });

  it('refuses more tiles than the band can draw', async () => {
    await expect(
      createHomeSection(
        {
          kind: 'category_band',
          config: { tiles: Array.from({ length: 9 }, (_, i) => ({ categorySlug: `c-${i}` })) },
        },
        null
      )
    ).rejects.toThrow();
  });
});

describe('hand-picked products resolve by slug, not by search', () => {
  /**
   * The regression. Hand-picked sections store slugs, and the first
   * implementation resolved them through full-text search —
   * `websearch_to_tsquery('field-oversized-hoodie')` does not match the
   * product titled "Field Oversized Hoodie", so every hand-picked row
   * rendered empty on the live page.
   */
  /** A product only a customer can see counts; `liveProduct()` excludes
   *  drafts, so a fixture has to be published before it is pickable. */
  const livePiece = async (title: string) => {
    const { createProductFixture } = await import('../helpers/db');
    const { publishProduct } = await import('@/modules/catalog/product-service');
    const made = await createProductFixture({ title, variants: 1 });
    await publishProduct(made.id, made.version, null);
    return made;
  };

  it('finds a product by its exact slug', async () => {
    const made = await livePiece('Field Oversized Hoodie');

    const found = await listProductCardsBySlugs([made.slug]);
    expect(found).toHaveLength(1);
    expect(found[0].slug).toBe(made.slug);
  });

  it('returns them in the order asked for, not the order the database likes', async () => {
    const a = await livePiece('Alpha Piece');
    const b = await livePiece('Beta Piece');
    const c = await livePiece('Gamma Piece');

    const asked = [c.slug, a.slug, b.slug];
    const found = await listProductCardsBySlugs(asked);
    expect(found.map((p) => p.slug)).toEqual(asked);
  });

  it('drops a slug that no longer exists rather than failing', async () => {
    const made = await livePiece('Still Here');

    const found = await listProductCardsBySlugs([made.slug, 'sold-and-withdrawn']);
    expect(found.map((p) => p.slug)).toEqual([made.slug]);
  });

  it('asks the database nothing when nothing is picked', async () => {
    expect(await listProductCardsBySlugs([])).toEqual([]);
  });
});
