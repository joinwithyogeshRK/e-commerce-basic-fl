/**
 * Upload limits, shared with the browser.
 *
 * `core/storage/image-store.ts` is the authority and checks every upload
 * again on the server — a limit enforced only by a file picker is not a
 * limit. These constants exist so the admin screen can refuse a 40 MB
 * photograph before spending a minute sending it, and so the number in the
 * hint text cannot drift away from the number that is enforced.
 *
 * Kept in `lib/` rather than imported from `core/storage` because that
 * module reaches for `node:fs` and must never be pulled into a client
 * bundle.
 */

/** Four megabytes. Mirrors `MAX_UPLOAD_BYTES`. */
export const MAX_UPLOAD_BYTES_CLIENT = 4 * 1024 * 1024;

/** The `accept` attribute for a product photograph picker. */
export const acceptAttribute = 'image/jpeg,image/png,image/webp,image/avif';
