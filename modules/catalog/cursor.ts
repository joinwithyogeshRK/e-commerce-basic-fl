import { AppError } from '@/core/errors/app-error';

/**
 * Keyset pagination cursors.
 *
 * Catalogue listings use keyset (seek) pagination rather than OFFSET.
 * OFFSET makes the database walk and discard every skipped row, so page 200
 * costs 200 pages of work, and a row inserted mid-browse shifts every
 * subsequent page by one — the reader sees an item twice or never.
 * A cursor naming the last row read has neither problem.
 *
 * The payload is opaque to clients but NOT a security boundary: it is
 * base64url, not encrypted, and carries only values the caller already saw.
 * Every field is re-validated on the way back in, so a forged cursor can
 * produce a wrong page but never an invalid query.
 */

export type Cursor = {
  /** Sort key of the last row on the previous page. */
  k: string | number | null;
  /**
   * Second sort key, for an ordering that needs two before the id.
   *
   * "Best selling" ranks by units, then by date, then by id — with one real
   * order almost every product ties at zero units, so without the date the
   * tie-break would be id alone and the page order would not match the
   * ORDER BY. A keyset predicate that disagrees with its ordering silently
   * drops rows.
   */
  k2?: string | number | null;
  /** Tie-breaker: the row id, which is unique and therefore total. */
  id: string;
};

export function encodeCursor(cursor: Cursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

export function decodeCursor(raw: string | undefined): Cursor | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as unknown;
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      typeof (parsed as Cursor).id !== 'string' ||
      !/^[0-9a-f-]{36}$/i.test((parsed as Cursor).id)
    ) {
      throw new Error('shape');
    }
    const k = (parsed as Cursor).k;
    if (k !== null && typeof k !== 'string' && typeof k !== 'number') throw new Error('key');
    return { k, id: (parsed as Cursor).id };
  } catch {
    throw AppError.validation('The pagination cursor is not valid.');
  }
}

/** Fetches one extra row to learn whether a further page exists. */
export function takePage<T>(rows: T[], limit: number): { items: T[]; hasMore: boolean } {
  const hasMore = rows.length > limit;
  return { items: hasMore ? rows.slice(0, limit) : rows, hasMore };
}
