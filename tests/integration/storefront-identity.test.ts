import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { getDb } from '@/core/db/client';
import { storeSettings } from '@/modules/platform/schema';
import { auditLogs } from '@/modules/platform/schema';
import {
  DEFAULT_IDENTITY,
  STOREFRONT_IDENTITY_KEY,
  clearStorefrontIdentity,
  hasStoredIdentity,
  readStorefrontIdentity,
  writeStorefrontIdentity,
} from '@/modules/platform/storefront-identity';
import { ensureRoles, resetDatabase, teardown } from '../helpers/db';

/**
 * The shop's own name and wording.
 *
 * ── Why the empty state is the first thing asserted ────────────────────────
 * This replaces four constants that every page already rendered. The one
 * unacceptable outcome is that moving them into a table changes what the
 * shop says before anybody has edited anything — a storefront whose name
 * goes blank on deploy because a row does not exist yet. So "nothing saved"
 * must read back exactly what was hardcoded, and that is tested before
 * anything else here.
 *
 * ── And why malformed JSON is tested ───────────────────────────────────────
 * The value is a JSONB column, which means a hand-edited row, a partial
 * migration or an older shape can all put something unreadable in front of
 * the one reader every page calls. Falling back to the defaults keeps the
 * shop up; throwing would take every page down over a settings row.
 */

const db = () => getDb();

beforeAll(ensureRoles);
beforeEach(resetDatabase);
afterAll(teardown);

const CUSTOM = {
  name: 'Harbour & Vine',
  wordmark: 'H&V',
  tagline: 'Made on the coast.',
  description: 'Small-batch knitwear and outerwear, cut and finished by hand.',
  announcements: ['Winter cuts are in', 'Free alterations on every jacket'],
  social: [{ label: 'Instagram', href: 'https://instagram.com/harbourvine' }],
};

describe('with nothing saved', () => {
  it('reads back exactly the wording the shop shipped with', async () => {
    expect(await readStorefrontIdentity()).toEqual(DEFAULT_IDENTITY);
  });

  it('knows it has not been customised', async () => {
    expect(await hasStoredIdentity()).toBe(false);
  });

  it('has defaults that are actually usable, not placeholders', async () => {
    // A default that fails its own schema would mean the fallback path is
    // one nobody can ever save from.
    expect(DEFAULT_IDENTITY.name.length).toBeGreaterThan(0);
    expect(DEFAULT_IDENTITY.description.length).toBeGreaterThan(0);
    await expect(writeStorefrontIdentity(DEFAULT_IDENTITY, null)).resolves.toBeTruthy();
  });
});

describe('saving', () => {
  it('stores and reads back what was written', async () => {
    await writeStorefrontIdentity(CUSTOM, null);
    expect(await readStorefrontIdentity()).toEqual(CUSTOM);
    expect(await hasStoredIdentity()).toBe(true);
  });

  it('records the change so the previous wording is recoverable', async () => {
    await writeStorefrontIdentity(CUSTOM, null);
    const entries = await db()
      .select({ action: auditLogs.action, changes: auditLogs.changes })
      .from(auditLogs)
      .where(eq(auditLogs.action, 'settings.storefront_identity_updated'));

    expect(entries).toHaveLength(1);
    const changes = entries[0].changes as { before: { name: string }; after: { name: string } };
    expect(changes.before.name).toBe(DEFAULT_IDENTITY.name);
    expect(changes.after.name).toBe('Harbour & Vine');
  });

  it('keeps one row however many times it is saved', async () => {
    await writeStorefrontIdentity(CUSTOM, null);
    await writeStorefrontIdentity({ ...CUSTOM, name: 'Second' }, null);
    await writeStorefrontIdentity({ ...CUSTOM, name: 'Third' }, null);

    const rows = await db()
      .select({ key: storeSettings.key })
      .from(storeSettings)
      .where(eq(storeSettings.key, STOREFRONT_IDENTITY_KEY));
    expect(rows).toHaveLength(1);
    expect((await readStorefrontIdentity()).name).toBe('Third');
  });

  it('allows a shop with no announcements and no social accounts', async () => {
    await writeStorefrontIdentity({ ...CUSTOM, announcements: [], social: [] }, null);
    const saved = await readStorefrontIdentity();
    expect(saved.announcements).toEqual([]);
    expect(saved.social).toEqual([]);
  });
});

describe('what it refuses', () => {
  it('refuses an empty shop name rather than storing a nameless shop', async () => {
    await expect(writeStorefrontIdentity({ ...CUSTOM, name: '   ' }, null)).rejects.toThrow();
    // And nothing was written.
    expect(await hasStoredIdentity()).toBe(false);
  });

  it('refuses a social link that is not a web address', async () => {
    await expect(
      writeStorefrontIdentity(
        { ...CUSTOM, social: [{ label: 'Instagram', href: 'javascript:alert(1)' }] },
        null
      )
    ).rejects.toThrow();
    await expect(
      writeStorefrontIdentity(
        { ...CUSTOM, social: [{ label: 'Instagram', href: 'instagram.com/x' }] },
        null
      )
    ).rejects.toThrow();
  });

  it('refuses more announcement lines than anybody would ever read', async () => {
    const tooMany = Array.from({ length: 7 }, (_, i) => `Line ${i}`);
    await expect(
      writeStorefrontIdentity({ ...CUSTOM, announcements: tooMany }, null)
    ).rejects.toThrow();
  });
});

describe('a damaged row', () => {
  it('falls back to the shipped wording instead of taking the shop down', async () => {
    await db()
      .insert(storeSettings)
      .values({ key: STOREFRONT_IDENTITY_KEY, value: { name: 'Half', nonsense: true } });

    // Every storefront page calls this. It must never throw.
    expect(await readStorefrontIdentity()).toEqual(DEFAULT_IDENTITY);
  });
});

describe('putting it back', () => {
  it('returns the shop to the wording it was built with', async () => {
    await writeStorefrontIdentity(CUSTOM, null);
    await clearStorefrontIdentity(null);

    expect(await hasStoredIdentity()).toBe(false);
    expect(await readStorefrontIdentity()).toEqual(DEFAULT_IDENTITY);
  });

  it('records that too', async () => {
    await writeStorefrontIdentity(CUSTOM, null);
    await clearStorefrontIdentity(null);
    const entries = await db()
      .select({ action: auditLogs.action })
      .from(auditLogs)
      .where(eq(auditLogs.action, 'settings.storefront_identity_cleared'));
    expect(entries).toHaveLength(1);
  });
});
