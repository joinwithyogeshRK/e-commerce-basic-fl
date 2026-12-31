import { readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_UPLOAD_BYTES,
  removeImage,
  acceptedMimeTypes,
  putImage,
  readDimensions,
  uploadAvailability,
  uploadDriver,
} from '@/core/storage/image-store';

/**
 * What may be uploaded, and what happens when nothing is configured.
 *
 * ── Why the refusals matter more than the happy path ───────────────────────
 * An upload endpoint is the one place in an admin area that accepts bytes
 * from outside, so every decision it makes about those bytes has to be made
 * on the server. The browser's `accept` attribute is a convenience for the
 * file picker and not a control: anyone can POST whatever they like at the
 * endpoint directly. These assert the server's own checks.
 *
 * ── Why the "not configured" case is tested at all ─────────────────────────
 * Because the failure mode is silence. If no storage driver is selected and
 * `putImage` quietly returned something, the catalogue would fill with rows
 * pointing at files that were never written, and the shop would show broken
 * images for products that look saved. Refusing loudly is the behaviour.
 */

afterEach(() => vi.unstubAllEnvs());

/** A real, minimal PNG: signature, IHDR length/type, then 4×4 dimensions. */
function png(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(32);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const view = new DataView(bytes.buffer);
  view.setUint32(8, 13);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
}

describe('what a photograph may be', () => {
  it('accepts the formats a browser and a CDN both handle', () => {
    expect(acceptedMimeTypes().sort()).toEqual([
      'image/avif',
      'image/jpeg',
      'image/png',
      'image/webp',
    ]);
  });

  it('refuses a file that is not an image, whatever it is called', async () => {
    await expect(putImage(png(4, 4), 'text/html', 'p1')).rejects.toThrow(/JPEG, PNG, WebP or AVIF/);
    await expect(putImage(png(4, 4), 'application/pdf', 'p1')).rejects.toThrow(/must be a/);
    await expect(putImage(png(4, 4), '', 'p1')).rejects.toThrow(/unknown type/);
  });

  it('refuses an empty file', async () => {
    await expect(putImage(new Uint8Array(0), 'image/png', 'p1')).rejects.toThrow(/empty/);
  });

  it('refuses a file over the size limit', async () => {
    const huge = new Uint8Array(MAX_UPLOAD_BYTES + 1);
    await expect(putImage(huge, 'image/png', 'p1')).rejects.toThrow(/limit is 4 MB/);
  });
});

describe('dimensions, read from the file itself', () => {
  it('reads a PNG header', () => {
    expect(readDimensions(png(1200, 1500))).toEqual({ width: 1200, height: 1500 });
  });

  it('returns nulls rather than throwing on something it cannot parse', () => {
    expect(readDimensions(new Uint8Array([1, 2, 3]))).toEqual({ width: null, height: null });
    expect(readDimensions(new Uint8Array(0))).toEqual({ width: null, height: null });
  });

  it('does not mistake a truncated PNG for a valid one', () => {
    const truncated = png(100, 100).slice(0, 12);
    expect(readDimensions(truncated)).toEqual({ width: null, height: null });
  });
});

describe('when no storage is configured', () => {
  it('refuses to write in production rather than pretending to', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('AWS_ENDPOINT_URL_S3', '');
    vi.stubEnv('AWS_ACCESS_KEY_ID', '');
    vi.stubEnv('AWS_SECRET_ACCESS_KEY', '');

    expect(uploadDriver()).toBe('none');
    expect(uploadAvailability().ok).toBe(false);
    await expect(putImage(png(4, 4), 'image/png', 'p1')).rejects.toThrow(/not set up yet/);
  });

  it('says what to do about it, not merely that it failed', () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('AWS_ENDPOINT_URL_S3', '');
    vi.stubEnv('AWS_ACCESS_KEY_ID', '');
    vi.stubEnv('AWS_SECRET_ACCESS_KEY', '');
    expect(uploadAvailability().reason).toMatch(/AWS_ENDPOINT_URL_S3/);
    // And it must still offer the route that does work.
    expect(uploadAvailability().reason).toMatch(/web address/);
  });

  it('prefers the Neon bucket over the local disk whenever it is configured', () => {
    vi.stubEnv('AWS_ENDPOINT_URL_S3', 'https://example.storage.neon.tech');
    vi.stubEnv('AWS_ACCESS_KEY_ID', 'key');
    vi.stubEnv('AWS_SECRET_ACCESS_KEY', 'secret');
    vi.stubEnv('NODE_ENV', 'development');
    expect(uploadDriver()).toBe('neon');
  });

  it('needs ALL THREE credentials, not some of them', () => {
    // A half-configured deployment must fall through to a driver that works
    // rather than build a client that fails on first use.
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('AWS_ENDPOINT_URL_S3', 'https://example.storage.neon.tech');
    vi.stubEnv('AWS_ACCESS_KEY_ID', '');
    vi.stubEnv('AWS_SECRET_ACCESS_KEY', 'secret');
    expect(uploadDriver()).toBe('disk');
  });

  it('warns that the development driver is not for production', () => {
    vi.stubEnv('AWS_ENDPOINT_URL_S3', '');
    vi.stubEnv('AWS_ACCESS_KEY_ID', '');
    vi.stubEnv('AWS_SECRET_ACCESS_KEY', '');
    vi.stubEnv('NODE_ENV', 'development');
    const availability = uploadAvailability();
    expect(availability.ok).toBe(true);
    expect(availability.reason).toMatch(/development only/);
  });
});

describe('the development driver', () => {
  it('writes the real bytes where the URL says they are', async () => {
    vi.stubEnv('AWS_ENDPOINT_URL_S3', '');
    vi.stubEnv('AWS_ACCESS_KEY_ID', '');
    vi.stubEnv('AWS_SECRET_ACCESS_KEY', '');
    vi.stubEnv('NODE_ENV', 'development');

    const bytes = png(640, 800);
    const productId = 'test-product-disk-driver';
    try {
      const stored = await putImage(bytes, 'image/png', productId);

      // Dimensions came out of the file, not out of the request.
      expect(stored.width).toBe(640);
      expect(stored.height).toBe(800);
      expect(stored.bytes).toBe(bytes.byteLength);

      // The stored key never contains anything the uploader chose.
      expect(stored.storageKey).toMatch(
        new RegExp(`^products/${productId}/[0-9a-f-]{36}\\.png$`)
      );
      expect(stored.url).toBe(`/${stored.storageKey.replace('products/', 'uploads/products/')}`);

      // And the file is actually there, byte for byte.
      const onDisk = await readFile(path.join(process.cwd(), 'public', stored.url));
      expect(new Uint8Array(onDisk)).toEqual(bytes);
    } finally {
      await rm(path.join(process.cwd(), 'public', 'uploads', 'products', productId), {
        recursive: true,
        force: true,
      });
    }
  });

  it('derives the extension from the bytes’ type, never from a filename', async () => {
    vi.stubEnv('AWS_ENDPOINT_URL_S3', '');
    vi.stubEnv('AWS_ACCESS_KEY_ID', '');
    vi.stubEnv('AWS_SECRET_ACCESS_KEY', '');
    vi.stubEnv('NODE_ENV', 'development');

    const productId = 'test-product-extension';
    try {
      // A JPEG content type must produce a .jpg key even though the bytes
      // below are a PNG header — the allow-list decides, and a file named
      // `shoe.jpg.html` can never decide how it is served.
      const stored = await putImage(png(4, 4), 'image/jpeg', productId);
      expect(stored.storageKey.endsWith('.jpg')).toBe(true);
    } finally {
      await rm(path.join(process.cwd(), 'public', 'uploads', 'products', productId), {
        recursive: true,
        force: true,
      });
    }
  });
});

/**
 * Removing the file as well as the row.
 *
 * ── The leak this closes ───────────────────────────────────────────────────
 * `deleteProductImage` removed the database row and left the bytes behind.
 * Nothing ever looks at an unreferenced blob, so they accumulate silently
 * and are billed just the same, and the only way to find them afterwards is
 * to diff the bucket against the table — which nobody does. Found by
 * deleting two test uploads and then seeing both still listed in the store.
 */
describe('removing a stored file', () => {
  it('does nothing for an image that was never stored here', async () => {
    vi.stubEnv('AWS_ENDPOINT_URL_S3', '');
    vi.stubEnv('AWS_ACCESS_KEY_ID', '');
    vi.stubEnv('AWS_SECRET_ACCESS_KEY', '');
    vi.stubEnv('NODE_ENV', 'development');
    // A photograph added by pasting a web address is hosted by somebody
    // else. Deleting their file is neither possible nor ours to attempt.
    await expect(removeImage('https://images.example.com/x.jpg', null)).resolves.toBeUndefined();
    await expect(removeImage(null, null)).resolves.toBeUndefined();
  });

  it('deletes a file the disk driver wrote', async () => {
    vi.stubEnv('AWS_ENDPOINT_URL_S3', '');
    vi.stubEnv('AWS_ACCESS_KEY_ID', '');
    vi.stubEnv('AWS_SECRET_ACCESS_KEY', '');
    vi.stubEnv('NODE_ENV', 'development');

    const productId = 'test-product-removal';
    const stored = await putImage(png(8, 8), 'image/png', productId);
    const onDisk = path.join(process.cwd(), 'public', stored.url);
    await expect(readFile(onDisk)).resolves.toBeTruthy();

    await removeImage(stored.url, stored.storageKey);

    await expect(readFile(onDisk)).rejects.toThrow();
    await rm(path.join(process.cwd(), 'public', 'uploads', 'products', productId), {
      recursive: true,
      force: true,
    });
  });

  it('never throws, because the row is already gone', async () => {
    vi.stubEnv('AWS_ENDPOINT_URL_S3', '');
    vi.stubEnv('AWS_ACCESS_KEY_ID', '');
    vi.stubEnv('AWS_SECRET_ACCESS_KEY', '');
    vi.stubEnv('NODE_ENV', 'development');
    // A leaked blob costs a fraction of a penny; a 500 on "remove this
    // photograph" costs the operator their afternoon.
    await expect(
      removeImage('/uploads/products/missing/nope.jpg', 'products/missing/nope.jpg')
    ).resolves.toBeUndefined();
  });
});
