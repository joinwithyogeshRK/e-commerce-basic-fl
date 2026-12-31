import { eq } from 'drizzle-orm';
import { unstable_cache } from 'next/cache';
import { z } from 'zod';
import { getDb, type Executor } from '@/core/db/client';
import { AppError } from '@/core/errors/app-error';
import { log } from '@/core/observability/context';
import type { SessionPrincipal } from '@/core/security/session';
import { storeSettings } from '@/modules/platform/schema';
import { recordAudit } from '@/modules/platform/audit-service';
import { safeRevalidate } from '@/modules/catalog/cache';
import { announcements, site, social } from '@/lib/site';

/**
 * The shop's name and the words that go with it.
 *
 * ── Why this moved out of a source file ────────────────────────────────────
 * The name, the tagline, the sentence under the footer logo and the three
 * lines that rotate across the top of every page were constants in
 * `lib/site.ts`. Changing any of them — a seasonal line, a corrected
 * description, a new Instagram account — meant an engineer, a commit and a
 * deployment, for text that belongs to whoever runs the shop and nobody
 * else. They are now rows, editable from Settings.
 *
 * ── Why `lib/site.ts` is still there ───────────────────────────────────────
 * It is the default. Nothing was deleted and nothing changed meaning: with
 * no row saved, every one of these reads exactly what it read before, so the
 * shop looks identical until somebody deliberately edits it. A settings
 * table whose empty state is blank text would be a worse thing than the
 * constants it replaced.
 *
 * ── On the cache ───────────────────────────────────────────────────────────
 * Read on every storefront page render, written about never. Cached under a
 * tag and invalidated on write, so an edit is visible immediately and a page
 * view is not a database round trip.
 */

export const STOREFRONT_IDENTITY_KEY = 'storefront.identity';

const linkSchema = z.object({
  label: z.string().trim().min(1).max(60),
  href: z
    .string()
    .trim()
    .max(500)
    .refine((value) => {
      try {
        const { protocol } = new URL(value);
        return protocol === 'http:' || protocol === 'https:';
      } catch {
        return false;
      }
    }, 'Must be a full web address beginning http:// or https://'),
});

export const storefrontIdentitySchema = z.object({
  /** Shown in the browser tab, the footer and anywhere the shop names itself. */
  name: z.string().trim().min(1).max(60),
  /** The drawn wordmark's text. Usually the name, occasionally not. */
  wordmark: z.string().trim().min(1).max(60),
  /** One line. Appears across the top when there are no announcements. */
  tagline: z.string().trim().min(1).max(160),
  /** The sentence search engines show, and the one under the footer logo. */
  description: z.string().trim().min(1).max(320),
  /**
   * Lines that rotate across the top of every page.
   *
   * Capped at six because they rotate on a five-second timer and a seventh
   * line is one almost nobody will ever see. An empty list is allowed and
   * means "show the tagline instead", which is what the header already does.
   */
  announcements: z.array(z.string().trim().min(1).max(120)).max(6),
  /** Social accounts. Empty means the footer shows no icons at all. */
  social: z.array(linkSchema).max(8),
});

export type StorefrontIdentity = z.infer<typeof storefrontIdentitySchema>;

/**
 * What the shop reads with nothing saved — the values that were hardcoded.
 * Exported so the admin form can offer "put it back how it was".
 */
export const DEFAULT_IDENTITY: StorefrontIdentity = {
  name: site.name,
  wordmark: site.wordmark,
  tagline: site.tagline,
  description: site.description,
  announcements: [...announcements],
  social: social.map((s) => ({ label: s.label, href: s.href })),
};

/**
 * The saved identity, or the shipped defaults.
 *
 * Falls back rather than throwing on a malformed row, for the same reason
 * the checkout policy does: one bad JSON value must not take the whole
 * storefront down, and the default is the text that was deployed, so it is a
 * safe thing to fall back to. The failure is loud in the log and silent on
 * the page.
 */
export async function readStorefrontIdentity(
  exec: Executor = getDb()
): Promise<StorefrontIdentity> {
  const d = exec as ReturnType<typeof getDb>;

  const [row] = await d
    .select({ value: storeSettings.value })
    .from(storeSettings)
    .where(eq(storeSettings.key, STOREFRONT_IDENTITY_KEY))
    .limit(1);

  if (!row) return DEFAULT_IDENTITY;

  const parsed = storefrontIdentitySchema.safeParse(row.value);
  if (!parsed.success) {
    log().error('settings.storefront_identity_invalid', {
      key: STOREFRONT_IDENTITY_KEY,
      issues: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
    });
    return DEFAULT_IDENTITY;
  }

  return parsed.data;
}

/** True when somebody has saved an identity; false when the defaults apply. */
export async function hasStoredIdentity(exec: Executor = getDb()): Promise<boolean> {
  const d = exec as ReturnType<typeof getDb>;
  const [row] = await d
    .select({ key: storeSettings.key })
    .from(storeSettings)
    .where(eq(storeSettings.key, STOREFRONT_IDENTITY_KEY))
    .limit(1);
  return Boolean(row);
}

export const STOREFRONT_IDENTITY_TAG = 'storefront:identity';

/** The cached read. Every storefront render goes through this one. */
export const cachedStorefrontIdentity = unstable_cache(
  () => readStorefrontIdentity(),
  ['storefront:identity'],
  { tags: [STOREFRONT_IDENTITY_TAG], revalidate: 300 }
);

export async function writeStorefrontIdentity(
  next: StorefrontIdentity,
  actor: SessionPrincipal | null,
  exec: Executor = getDb()
): Promise<StorefrontIdentity> {
  const parsed = storefrontIdentitySchema.safeParse(next);
  if (!parsed.success) {
    throw AppError.validation(
      'Those storefront details are not valid.',
      parsed.error.issues.map((i) => ({
        path: i.path.join('.'),
        message: i.message,
        code: i.code,
      }))
    );
  }

  const d = exec as ReturnType<typeof getDb>;
  const previous = await readStorefrontIdentity(d);

  await d
    .insert(storeSettings)
    .values({
      key: STOREFRONT_IDENTITY_KEY,
      value: parsed.data,
      updatedBy: actor?.userId ?? null,
    })
    .onConflictDoUpdate({
      target: storeSettings.key,
      set: { value: parsed.data, updatedBy: actor?.userId ?? null, updatedAt: new Date() },
    });

  await recordAudit(
    {
      actor,
      action: 'settings.storefront_identity_updated',
      // No resourceId: `audit_logs.resource_id` is a uuid column and a
      // settings key is not one. The action and the before/after say
      // everything there is to say about which row this was.
      resourceType: 'store_setting',
      changes: { before: previous, after: parsed.data },
    },
    d
  );

  // Without this the edit is invisible for up to five minutes, which reads
  // as "the save did not work" and gets pressed again. Swallowed outside a
  // request scope — a job or a test — where the write has already committed
  // and there is no page cache to clear.
  safeRevalidate(STOREFRONT_IDENTITY_TAG);

  return parsed.data;
}

/** Puts the shop back to the text it shipped with. */
export async function clearStorefrontIdentity(
  actor: SessionPrincipal | null,
  exec: Executor = getDb()
): Promise<void> {
  const d = exec as ReturnType<typeof getDb>;
  const previous = await readStorefrontIdentity(d);

  await d.delete(storeSettings).where(eq(storeSettings.key, STOREFRONT_IDENTITY_KEY));

  await recordAudit(
    {
      actor,
      action: 'settings.storefront_identity_cleared',
      resourceType: 'store_setting',
      changes: { before: previous, after: DEFAULT_IDENTITY },
    },
    d
  );

  safeRevalidate(STOREFRONT_IDENTITY_TAG);
}
