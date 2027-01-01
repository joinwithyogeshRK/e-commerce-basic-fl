import { NextResponse } from 'next/server';
import { getObject, readBucketConfig } from '@/core/storage/neon-bucket';

export const runtime = 'nodejs';

/**
 * Serves one stored photograph.
 *
 * ── Why the bytes come through here at all ─────────────────────────────────
 * The bucket is `public_read` and its own URL works — anonymously, with the
 * right content type, measured. But Neon has no CDN and serves every read
 * from one region: roughly three times the latency of an edge-cached asset,
 * paid on every image of every product card. This route sits on our domain,
 * so Vercel's cache sits in front of it while the bytes stay in Neon.
 *
 * ── Why it is safe to cache this hard ──────────────────────────────────────
 * A key contains a UUID generated at upload and is never rewritten — a new
 * photograph is a new key. `immutable` is therefore a statement of fact, and
 * a year is as good as forever. Deleting an image removes the row that
 * references it, so nothing links to the cached copy afterwards.
 *
 * ── Why it is not behind `route()` ─────────────────────────────────────────
 * That wrapper returns the JSON envelope every other endpoint speaks, and
 * this one returns bytes. It is public, unauthenticated and read-only — the
 * same reach as the `/public` directory it replaces — so there is nothing
 * for the wrapper to enforce here.
 */
export async function GET(
  _request: Request,
  segment: { params: Promise<{ key: string[] }> }
): Promise<Response> {
  const { key: segments } = await segment.params;
  const key = (segments ?? []).join('/');

  /*
   * The key is ours, so anything that does not look like one is refused
   * before it reaches the bucket. `..` is the specific thing being kept out:
   * S3 keys are opaque strings and traversal means nothing to the bucket,
   * but this value also reaches a filesystem path in the development driver,
   * and a rule that holds in one place and not the other is the kind that
   * gets lost in a refactor.
   */
  if (!key || key.includes('..') || !/^[A-Za-z0-9/._-]+$/.test(key)) {
    return new NextResponse('Not found', { status: 404 });
  }

  const config = readBucketConfig();
  if (!config) {
    // Nothing is configured, so nothing can be served. Not an error — a
    // deployment without a bucket simply has no stored photographs.
    return new NextResponse('Not found', { status: 404 });
  }

  const object = await getObject(key, config);
  if (!object) return new NextResponse('Not found', { status: 404 });

  return new NextResponse(Buffer.from(object.body), {
    headers: {
      'content-type': object.contentType,
      'content-length': String(object.body.byteLength),
      'cache-control': 'public, max-age=31536000, immutable',
      /*
       * Belt and braces on the one route that returns bytes somebody
       * uploaded. The upload path reads the real type from the file's magic
       * number, so a stored object should already be what it claims — but
       * this route also serves objects put in the bucket by other means,
       * and `nosniff` costs nothing.
       *
       * `Content-Security-Policy: sandbox` is the stronger half: even if a
       * document did get served from here, it would run with no script, no
       * same-origin access and no forms.
       */
      'x-content-type-options': 'nosniff',
      'content-security-policy': 'sandbox; default-src \'none\'',
      ...(object.etag ? { etag: object.etag } : {}),
    },
  });
}
