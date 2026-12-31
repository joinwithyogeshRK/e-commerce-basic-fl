import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { keyFromPublicUrl, publicUrlFor } from '@/core/storage/neon-bucket';

/**
 * The route that serves stored photographs.
 *
 * ── Why this route exists at all ───────────────────────────────────────────
 * The bucket is `public_read` and its own URL serves anonymously — verified
 * against the live endpoint. But Neon has no CDN and reads come from one
 * region at roughly three times the latency of an edge-cached asset, paid on
 * every image of every product card. Serving through our own domain puts
 * Vercel's cache in front while the bytes stay in Neon.
 *
 * ── Why the guard is asserted on the source ────────────────────────────────
 * The handler needs a live bucket and Next's request scope to invoke. What
 * must not regress is the shape of the key check and the cache header, both
 * of which are visible in the file and neither of which has a runtime
 * surface short of a deployment.
 */

const route = readFileSync('app/api/v1/media/[...key]/route.ts', 'utf8');

describe('the key a media URL carries', () => {
  it('round-trips through the public path', () => {
    const key = 'products/01a27862-34a0-702d-b8f3-0eafcc94f088/abc.jpg';
    expect(keyFromPublicUrl(publicUrlFor(key))).toBe(key);
  });

  it('is recovered from an absolute URL too', () => {
    // Rows written before the host was known, or copied between
    // environments, can carry a full URL.
    const key = 'products/p/one.jpg';
    expect(keyFromPublicUrl(`https://shop.example.com/api/v1/media/${key}`)).toBe(key);
  });

  it('returns null for a URL that is not ours', () => {
    // An image added by pasting someone else's web address has no key here,
    // and must never be mistaken for one — deleting it would try to remove
    // an object that is not ours.
    expect(keyFromPublicUrl('https://images.example.com/photo.jpg')).toBeNull();
    expect(keyFromPublicUrl('/catalog/legacy.jpg')).toBeNull();
  });
});

describe('the route guard', () => {
  it('refuses traversal', () => {
    expect(route).toContain("key.includes('..')");
  });

  it('accepts only characters a generated key can contain', () => {
    const pattern = route.match(/!\/\^\[([^\]]+)\]\+\$\/\.test\(key\)/);
    expect(pattern, 'the key allow-list is still a regex test').toBeTruthy();
    // No spaces, no percent escapes, no backslashes.
    expect(pattern?.[1]).toBe('A-Za-z0-9/._-');
  });

  it('answers 404 rather than 500 for a key that is not there', () => {
    // A product whose photograph was removed should render as a gap, not
    // take the page down.
    expect(route).toContain('if (!object) return new NextResponse(');
  });

  it('caches hard, because a key is immutable', () => {
    expect(route).toContain("'cache-control': 'public, max-age=31536000, immutable'");
  });

  it('passes the stored content type through rather than guessing', () => {
    expect(route).toContain("'content-type': object.contentType");
  });
});
