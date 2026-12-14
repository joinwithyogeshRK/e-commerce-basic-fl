/**
 * Slug generation.
 *
 * Slugs are part of the public URL and therefore part of the product's SEO
 * identity. They are generated once at creation and never silently changed:
 * editing a title rewrites the title, not the URL, because a changing URL
 * discards accumulated search ranking and breaks every inbound link.
 * An administrator can change a slug explicitly, which is an informed choice.
 */

const MAX_SLUG_LENGTH = 140;

export function slugify(input: string): string {
  return input
    .normalize('NFKD')
    // Strip combining marks so "é" becomes "e" rather than disappearing.
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/['\u2019]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_SLUG_LENGTH)
    .replace(/-+$/g, '');
}

/**
 * Appends a numeric discriminator: `linen-shirt` -> `linen-shirt-2`.
 *
 * Used only after the database rejects a duplicate, never pre-emptively — a
 * pre-check is a race, the unique index is the truth.
 */
export function withDiscriminator(slug: string, n: number): string {
  const suffix = `-${n}`;
  return `${slug.slice(0, MAX_SLUG_LENGTH - suffix.length).replace(/-+$/g, '')}${suffix}`;
}

export function isValidSlug(value: string): boolean {
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value) && value.length <= MAX_SLUG_LENGTH;
}
