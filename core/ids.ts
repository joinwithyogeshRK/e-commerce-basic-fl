import { randomBytes, randomUUID } from 'node:crypto';

/**
 * UUIDv7 — time-ordered identifiers.
 *
 * Why not v4: primary keys on high-insert marketplace tables (orders,
 * order_items, inventory_movements, audit_logs) are the hottest B-tree
 * indexes in the system. Random v4 keys scatter inserts across the whole
 * index, inflating page splits and WAL. v7 keys are monotonic by millisecond,
 * so inserts append to the right-hand edge of the index the way a bigserial
 * would, while staying globally unique and non-enumerable.
 *
 * Layout (RFC 9562): 48-bit big-endian millisecond timestamp, 4-bit version,
 * 12 bits of randomness, 2-bit variant, 62 bits of randomness.
 */
export function uuidv7(now: number = Date.now()): string {
  const bytes = randomBytes(16);

  const ts = BigInt(now);
  bytes[0] = Number((ts >> 40n) & 0xffn);
  bytes[1] = Number((ts >> 32n) & 0xffn);
  bytes[2] = Number((ts >> 24n) & 0xffn);
  bytes[3] = Number((ts >> 16n) & 0xffn);
  bytes[4] = Number((ts >> 8n) & 0xffn);
  bytes[5] = Number(ts & 0xffn);

  bytes[6] = (bytes[6] & 0x0f) | 0x70; // version 7
  bytes[8] = (bytes[8] & 0x3f) | 0x80; // variant 10

  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Extracts the embedded millisecond timestamp from a v7 id. */
export function uuidv7Timestamp(id: string): number {
  const hex = id.replace(/-/g, '').slice(0, 12);
  return Number.parseInt(hex, 16);
}

/** Opaque, URL-safe public identifier for user-facing references. */
export function publicId(prefix: string, bytes = 9): string {
  return `${prefix}_${randomBytes(bytes).toString('base64url')}`;
}

/**
 * Human-quotable order reference. Deliberately not the primary key: support
 * staff read these aloud, and we never want a guessable PK in that position.
 */
export function orderNumber(now = new Date()): string {
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const d = String(now.getUTCDate()).padStart(2, '0');
  const rand = randomBytes(3).toString('hex').toUpperCase();
  return `AO-${y}${m}${d}-${rand}`;
}

export const correlationId = (): string => randomUUID();
