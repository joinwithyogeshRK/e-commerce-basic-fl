import { customType } from 'drizzle-orm/pg-core';
import { fromNumericString, toNumericString, type Minor } from '../money';
import { uuidv7 } from '../ids';
import { pgTable, timestamp, uuid } from 'drizzle-orm/pg-core';

/**
 * Monetary column.
 *
 * Stored as Postgres `numeric(12,2)` — exact decimal, never float — and
 * surfaced to TypeScript as branded integer minor units so arithmetic in the
 * domain layer cannot silently use floating point.
 */
export const money = customType<{ data: Minor; driverData: string }>({
  dataType: () => 'numeric(12, 2)',
  fromDriver: (value) => fromNumericString(value),
  toDriver: (value) => toNumericString(value),
});

/** Primary key column: time-ordered UUIDv7 generated in the application. */
export const primaryId = () =>
  uuid('id')
    .primaryKey()
    .$defaultFn(() => uuidv7());

export const createdAt = () =>
  timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow();

export const updatedAt = () =>
  timestamp('updated_at', { withTimezone: true, mode: 'date' })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

/** Soft deletion marker — applied only where history must outlive the row. */
export const deletedAt = () =>
  timestamp('deleted_at', { withTimezone: true, mode: 'date' });

export const timestamps = { createdAt: createdAt(), updatedAt: updatedAt() };

export { pgTable };
