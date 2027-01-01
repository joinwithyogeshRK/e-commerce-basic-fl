import { randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { AppError } from '@/core/errors/app-error';
import { log } from '@/core/observability/context';
import { MAX_UPLOAD_BYTES_CLIENT } from '@/lib/upload-limits';
import {
  deleteObject,
  keyFromPublicUrl,
  publicUrlFor,
  putObject,
  readBucketConfig,
} from '@/core/storage/neon-bucket';

/**
 * Where an uploaded product photograph goes.
 *
 * ── Why there is a driver at all ───────────────────────────────────────────
 * Until now there was no upload path of any kind: `product_images` stored a
 * URL, and the only way to fill it was for somebody with database access to
 * paste one in. That is not a thing the person running the shop can do, so
 * in practice the catalogue's photography was whatever had been committed to
 * `/public` — forty-five files, fixed at deploy time.
 *
 * ── Why bytes still do not go in Postgres ──────────────────────────────────
 * The schema comment on `product_images` says image bytes in a relational
 * database bloat every backup, defeat CDN caching and cannot be transformed
 * on the fly, and that is still true. This stores the bytes somewhere a CDN
 * can serve them and keeps the row as a reference.
 *
 * ── The two drivers ────────────────────────────────────────────────────────
 * `neon`  — Neon Object Storage, selected when the S3 credentials are
 *           present. The bytes live beside the database that references
 *           them, under the same account. This is the one that works in
 *           production.
 * `disk`  — writes into `public/uploads` so the feature is usable on a
 *           developer's machine with no account anywhere. It REFUSES to run
 *           in production, because Vercel's filesystem is read-only and
 *           ephemeral: a write would either fail outright or succeed and
 *           then vanish on the next deployment, which is worse — the
 *           catalogue would appear to work and then lose its photographs.
 *
 * With neither configured, `putImage` throws a message that says what to do,
 * and the admin screen offers the URL field instead. Nothing silently
 * pretends to have stored a file.
 *
 * ── On Vercel Blob, which used to be here ──────────────────────────────────
 * It was added because I asserted, twice and wrongly, that Neon had no
 * object storage. The credentials were in the environment the whole time.
 * Keeping both would leave every future reader to work out which one is
 * real, so the Blob driver is gone.
 */

export type StoredImage = {
  url: string;
  storageKey: string;
  width: number | null;
  height: number | null;
  bytes: number;
};

/** What a browser may send. Anything else is refused before it is written. */
const ACCEPTED: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/avif': 'avif',
};

/**
 * Four megabytes.
 *
 * A product photograph straight off a phone is one to three; anything much
 * larger is an unprocessed original that would be slow for every customer
 * who loads the page. The limit is enforced here rather than only in the
 * browser, because the browser is not a place security decisions are made.
 */
export const MAX_UPLOAD_BYTES = MAX_UPLOAD_BYTES_CLIENT;

export function acceptedMimeTypes(): string[] {
  return Object.keys(ACCEPTED);
}

export type UploadDriver = 'neon' | 'disk' | 'none';

export function uploadDriver(): UploadDriver {
  if (readBucketConfig()) return 'neon';
  if (process.env.NODE_ENV !== 'production') return 'disk';
  return 'none';
}

export function isUploadConfigured(): boolean {
  return uploadDriver() !== 'none';
}

/**
 * Explains the current state in a sentence an operator can act on.
 * Returned to the admin screen so it can say why the upload box is missing.
 */
export function uploadAvailability(): { ok: boolean; reason: string } {
  switch (uploadDriver()) {
    case 'neon':
      return { ok: true, reason: 'Photographs are stored in Neon Object Storage.' };
    case 'disk':
      return {
        ok: true,
        reason:
          'Photographs are being saved to this machine’s public/uploads folder. ' +
          'That works for development only — the bucket credentials are what a ' +
          'deployment needs.',
      };
    default:
      return {
        ok: false,
        reason:
          'Uploading is not set up yet, so photographs have to be added by pasting ' +
          'a web address. Set AWS_ENDPOINT_URL_S3, AWS_ACCESS_KEY_ID and ' +
          'AWS_SECRET_ACCESS_KEY to turn uploading on.',
      };
  }
}

/* ------------------------------------------------------------------ *
 *  What the bytes actually are
 * ------------------------------------------------------------------ */

/**
 * The image format these bytes really are, or null if they are not one.
 *
 * ── Why the declared type is not enough ────────────────────────────────────
 * It is whatever the uploader typed into a header. A PHP script sent as
 * `Content-Type: image/jpeg` was accepted and stored — found by doing
 * exactly that. It could not execute (the extension comes from the
 * allow-list, not the filename) but it was served back under a content type
 * it did not have, and a browser that sniffs rather than believes the header
 * will happily render HTML delivered that way. That is stored cross-site
 * scripting on our own origin, and the only thing standing between the two
 * was a header the attacker wrote.
 *
 * So the type is read from the first bytes of the file and the declared one
 * is ignored entirely. A file that is not an image has no magic number to
 * forge.
 */
export function sniffImageType(bytes: Uint8Array): string | null {
  const at = (i: number) => bytes[i];
  const ascii = (start: number, end: number) =>
    String.fromCharCode(...bytes.slice(start, end));

  // JPEG: SOI marker.
  if (bytes.length > 3 && at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff) {
    return 'image/jpeg';
  }

  // PNG: the eight-byte signature.
  if (
    bytes.length > 8 &&
    at(0) === 0x89 &&
    ascii(1, 4) === 'PNG' &&
    at(4) === 0x0d &&
    at(5) === 0x0a &&
    at(6) === 0x1a &&
    at(7) === 0x0a
  ) {
    return 'image/png';
  }

  // WebP: a RIFF container whose form type is WEBP.
  if (bytes.length > 12 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') {
    return 'image/webp';
  }

  // AVIF: an ISO base-media box whose brand is avif or avis.
  if (bytes.length > 12 && ascii(4, 8) === 'ftyp') {
    const brand = ascii(8, 12);
    if (brand === 'avif' || brand === 'avis') return 'image/avif';
  }

  return null;
}

/* ------------------------------------------------------------------ *
 *  Dimensions
 * ------------------------------------------------------------------ */

/**
 * Width and height, read from the file's own header.
 *
 * Done by hand rather than with an image library because all that is wanted
 * is two integers, and the alternative is a decoder — native bindings, a
 * build step and a megabyte of dependency — to read bytes that sit at a
 * fixed offset in every one of these formats. Returns nulls rather than
 * throwing: a photograph whose header this does not understand is still a
 * perfectly good photograph, and the column is nullable for that reason.
 */
export function readDimensions(bytes: Uint8Array): { width: number | null; height: number | null } {
  const none = { width: null, height: null };
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  try {
    // PNG: an IHDR chunk at a fixed offset carries both as big-endian 32s.
    if (bytes.length > 24 && bytes[0] === 0x89 && bytes[1] === 0x50) {
      return { width: view.getUint32(16), height: view.getUint32(20) };
    }

    // JPEG: walk the marker chain to the start-of-frame, which holds them.
    if (bytes.length > 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
      let offset = 2;
      while (offset + 9 < bytes.length) {
        if (bytes[offset] !== 0xff) {
          offset += 1;
          continue;
        }
        const marker = bytes[offset + 1];
        // SOF0..SOF15, excluding the four that are not frame headers.
        const isFrame =
          marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
        if (isFrame) {
          return { height: view.getUint16(offset + 5), width: view.getUint16(offset + 7) };
        }
        offset += 2 + view.getUint16(offset + 2);
      }
      return none;
    }

    // WebP: RIFF container, and the dimensions sit differently in each of
    // its three sub-formats.
    if (bytes.length > 30 && String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF') {
      const kind = String.fromCharCode(...bytes.slice(12, 16));
      if (kind === 'VP8 ') {
        return {
          width: view.getUint16(26, true) & 0x3fff,
          height: view.getUint16(28, true) & 0x3fff,
        };
      }
      if (kind === 'VP8L') {
        const bits = view.getUint32(21, true);
        return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
      }
      if (kind === 'VP8X') {
        const w = bytes[24] | (bytes[25] << 8) | (bytes[26] << 16);
        const h = bytes[27] | (bytes[28] << 8) | (bytes[29] << 16);
        return { width: w + 1, height: h + 1 };
      }
    }
  } catch {
    // A truncated or malformed header is not worth a 500; the row stores
    // nulls and the image still displays at its natural size.
    return none;
  }

  return none;
}

/* ------------------------------------------------------------------ *
 *  Writing
 * ------------------------------------------------------------------ */

/**
 * Validates and stores one photograph.
 *
 * The content type is taken from the bytes' declared type and checked
 * against the allow-list; the extension is derived from that type and never
 * from the uploaded filename, so a file called `shoe.jpg.html` cannot decide
 * what it is served as.
 */
/**
 * Removes a stored file.
 *
 * ── Why this exists ────────────────────────────────────────────────────────
 * `deleteProductImage` removed the row and left the bytes. Nothing else ever
 * looks at an unreferenced blob, so they accumulate silently and are billed
 * for just the same — and the only way to find them later is to diff the
 * bucket against the table, which nobody does.
 *
 * ── Why a failure here is not an error ─────────────────────────────────────
 * The row is already gone by the time this runs, and it has to be: deleting
 * the file first would risk removing the picture of an image row that then
 * fails to delete, which is a broken catalogue rather than a wasted file. So
 * a failure is logged and swallowed. A leaked blob costs a fraction of a
 * penny; a 500 on "remove this photograph" costs the operator their
 * afternoon.
 *
 * Takes the stored URL, and does nothing for a row that has none — an image
 * added by pasting a web address is hosted by somebody else, and deleting
 * their file is neither possible nor ours to attempt.
 */
export async function removeImage(url: string | null, storageKey: string | null): Promise<void> {
  if (!url) return;

  try {
    const config = readBucketConfig();
    const key = keyFromPublicUrl(url);
    if (config && key) {
      await deleteObject(key, config);
      return;
    }

    // The disk driver. Only paths this process wrote, identified by the key
    // it generated — never a path taken from the url.
    if (storageKey && url.startsWith('/uploads/')) {
      const filename = storageKey.split('/').pop();
      const productId = storageKey.split('/')[1];
      if (!filename || !productId) return;
      await rm(path.join(process.cwd(), 'public', 'uploads', 'products', productId, filename), {
        force: true,
      });
    }
  } catch (error) {
    log().warn('storage.image_delete_failed', { url, reason: String(error) });
  }
}

export async function putImage(
  bytes: Uint8Array,
  declaredType: string,
  productId: string
): Promise<StoredImage> {
  if (bytes.byteLength === 0) {
    throw AppError.validation('That file is empty.');
  }
  /*
   * Size before type. A forty-megabyte file is refused for being
   * forty megabytes, which is the useful thing to tell somebody, rather
   * than for failing a format check it was never going to reach.
   */
  if (bytes.byteLength > MAX_UPLOAD_BYTES) {
    throw AppError.validation(
      `That photograph is ${(bytes.byteLength / 1024 / 1024).toFixed(1)} MB. The limit is ${MAX_UPLOAD_BYTES / 1024 / 1024} MB — please use a smaller one.`
    );
  }

  /*
   * The bytes decide, not the header.
   *
   * `declaredType` is only used to tell the operator what they appear to
   * have picked when it is refused. Everything that follows — the stored
   * content type, the extension, what the media route serves it as — comes
   * from `sniffImageType`.
   */
  const contentType = sniffImageType(bytes);
  const extension = contentType ? ACCEPTED[contentType] : undefined;
  if (!contentType || !extension) {
    throw AppError.validation(
      `That file is not an image — it was sent as ${declaredType || 'an unknown type'}, ` +
        'but its contents are not a JPEG, PNG, WebP or AVIF.'
    );
  }
  // The key is ours, not the uploader's. A name chosen by whoever uploaded
  // the file is a path, and a path is something to be traversed.
  const storageKey = `products/${productId}/${randomUUID()}.${extension}`;
  const { width, height } = readDimensions(bytes);

  const driver = uploadDriver();

  if (driver === 'neon') {
    const config = readBucketConfig();
    if (!config) throw AppError.validation(uploadAvailability().reason);
    await putObject(storageKey, bytes, contentType, config);
    // Our own path, not the bucket's: see `publicUrlFor` for why.
    return {
      url: publicUrlFor(storageKey),
      storageKey,
      width,
      height,
      bytes: bytes.byteLength,
    };
  }

  if (driver === 'disk') {
    const directory = path.join(process.cwd(), 'public', 'uploads', 'products', productId);
    await mkdir(directory, { recursive: true });
    const filename = storageKey.split('/').pop() as string;
    await writeFile(path.join(directory, filename), bytes);
    return {
      url: `/uploads/products/${productId}/${filename}`,
      storageKey,
      width,
      height,
      bytes: bytes.byteLength,
    };
  }

  throw AppError.validation(uploadAvailability().reason);
}
