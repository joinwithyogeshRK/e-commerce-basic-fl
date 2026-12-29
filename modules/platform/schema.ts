import { relations, sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { createdAt, money, primaryId, timestamps } from '@/core/db/types';
import { users } from '@/modules/identity/schema';
import { products, productVariants } from '@/modules/catalog/schema';
import { orders } from '@/modules/orders/schema';

/* ------------------------------------------------------------------ *
 *  Idempotency
 * ------------------------------------------------------------------ */

export const idempotencyStatusEnum = pgEnum('idempotency_status', [
  'in_progress',
  'completed',
  'failed',
]);

/**
 * Request-level idempotency.
 *
 * A customer on a flaky connection will retry "Place order". The unique index
 * on (scope, key) is the lock: the first request wins the INSERT, concurrent
 * duplicates collide and either wait for or replay the stored response.
 *
 * `requestFingerprint` guards against a client reusing one key for a different
 * payload — that is a client bug and must fail loudly, not silently return
 * someone else's order.
 */
export const idempotencyRecords = pgTable(
  'idempotency_records',
  {
    id: primaryId(),
    scope: varchar('scope', { length: 80 }).notNull(),
    key: varchar('key', { length: 255 }).notNull(),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
    requestFingerprint: varchar('request_fingerprint', { length: 64 }).notNull(),
    status: idempotencyStatusEnum('status').notNull().default('in_progress'),
    responseStatus: integer('response_status'),
    responseBody: jsonb('response_body'),
    /** Resource produced by the first successful attempt. */
    resourceId: uuid('resource_id'),
    lockedAt: timestamp('locked_at', { withTimezone: true, mode: 'date' }),
    completedAt: timestamp('completed_at', { withTimezone: true, mode: 'date' }),
    expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'date' }).notNull(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('idempotency_scope_key_uq').on(t.scope, t.key),
    index('idempotency_expiry_idx').on(t.expiresAt),
  ]
);

/* ------------------------------------------------------------------ *
 *  Background jobs
 * ------------------------------------------------------------------ */

export const jobStatusEnum = pgEnum('job_status', [
  'queued',
  'running',
  'succeeded',
  'failed',
  'dead_letter',
  'cancelled',
]);

/**
 * Postgres-backed job queue.
 *
 * A dedicated broker (SQS, BullMQ/Redis) is not justified yet: job volume is
 * bounded by order volume, we already run Postgres, and `FOR UPDATE SKIP
 * LOCKED` gives correct competing-consumer semantics without a second piece
 * of infrastructure to operate. The repository interface is the seam if that
 * changes.
 */
export const backgroundJobs = pgTable(
  'background_jobs',
  {
    id: primaryId(),
    queue: varchar('queue', { length: 64 }).notNull().default('default'),
    type: varchar('type', { length: 120 }).notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default({}),
    status: jobStatusEnum('status').notNull().default('queued'),
    priority: smallint('priority').notNull().default(0),
    runAt: timestamp('run_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(5),
    lastError: text('last_error'),
    lockedAt: timestamp('locked_at', { withTimezone: true, mode: 'date' }),
    lockedBy: varchar('locked_by', { length: 64 }),
    completedAt: timestamp('completed_at', { withTimezone: true, mode: 'date' }),
    /** Set when retries are exhausted; these rows need a human. */
    deadLetteredAt: timestamp('dead_lettered_at', { withTimezone: true, mode: 'date' }),
    /** Optional dedupe key so the same logical job is not enqueued twice. */
    uniqueKey: varchar('unique_key', { length: 200 }),
    correlationId: varchar('correlation_id', { length: 64 }),
    ...timestamps,
  },
  (t) => [
    // The claim query: WHERE status='queued' AND run_at <= now() ORDER BY priority, run_at
    index('background_jobs_claim_idx')
      .on(t.status, t.priority, t.runAt)
      .where(sql`${t.status} = 'queued'`),
    uniqueIndex('background_jobs_unique_key_uq')
      .on(t.uniqueKey)
      .where(sql`${t.uniqueKey} IS NOT NULL AND ${t.status} IN ('queued','running')`),
    index('background_jobs_dead_letter_idx')
      .on(t.deadLetteredAt)
      .where(sql`${t.deadLetteredAt} IS NOT NULL`),
    check('background_jobs_attempts_bounded', sql`${t.attempts} <= ${t.maxAttempts} + 1`),
  ]
);

/* ------------------------------------------------------------------ *
 *  Rate limiting
 * ------------------------------------------------------------------ */

/**
 * Fixed-window counters. Postgres is not the ideal store for this — Redis is —
 * but it is the store we already have, the write volume is modest, and an
 * atomic UPSERT gives a correct count under concurrency. `RateLimiter` is the
 * interface to swap when Upstash/Redis is introduced.
 */
export const rateLimitCounters = pgTable(
  'rate_limit_counters',
  {
    bucket: varchar('bucket', { length: 200 }).primaryKey(),
    count: integer('count').notNull().default(0),
    expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'date' }).notNull(),
  },
  (t) => [index('rate_limit_expiry_idx').on(t.expiresAt)]
);

/* ------------------------------------------------------------------ *
 *  Audit
 * ------------------------------------------------------------------ */

/**
 * Append-only record of privileged actions. Never updated, never deleted by
 * the application; retention is a scheduled job's responsibility.
 */
export const auditLogs = pgTable(
  'audit_logs',
  {
    id: primaryId(),
    actorUserId: uuid('actor_user_id').references(() => users.id, { onDelete: 'set null' }),
    actorRole: varchar('actor_role', { length: 64 }),
    action: varchar('action', { length: 120 }).notNull(),
    resourceType: varchar('resource_type', { length: 64 }).notNull(),
    resourceId: uuid('resource_id'),
    /** Before/after diff, already scrubbed of secrets by the writer. */
    changes: jsonb('changes').$type<Record<string, unknown>>(),
    ip: varchar('ip', { length: 45 }),
    userAgent: text('user_agent'),
    correlationId: varchar('correlation_id', { length: 64 }),
    createdAt: createdAt(),
  },
  (t) => [
    index('audit_logs_actor_idx').on(t.actorUserId, t.createdAt),
    index('audit_logs_resource_idx').on(t.resourceType, t.resourceId),
    index('audit_logs_created_idx').on(t.createdAt),
  ]
);

/* ------------------------------------------------------------------ *
 *  Promotions
 * ------------------------------------------------------------------ */

export const discountTypeEnum = pgEnum('discount_type', ['percentage', 'fixed', 'free_shipping']);

export const coupons = pgTable(
  'coupons',
  {
    id: primaryId(),
    code: varchar('code', { length: 64 }).notNull(),
    description: text('description'),
    discountType: discountTypeEnum('discount_type').notNull(),
    /** Basis points for percentage, minor units for fixed. */
    discountValue: integer('discount_value').notNull(),
    minSpend: money('min_spend'),
    maxDiscount: money('max_discount'),
    currency: varchar('currency', { length: 3 }).notNull().default('INR'),
    usageLimit: integer('usage_limit'),
    usageCount: integer('usage_count').notNull().default(0),
    perUserLimit: integer('per_user_limit').notNull().default(1),
    startsAt: timestamp('starts_at', { withTimezone: true, mode: 'date' }),
    endsAt: timestamp('ends_at', { withTimezone: true, mode: 'date' }),
    isActive: integer('is_active').notNull().default(1),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('coupons_code_uq').on(sql`upper(${t.code})`),
    index('coupons_active_window_idx').on(t.startsAt, t.endsAt),
    check('coupons_usage_within_limit', sql`${t.usageLimit} IS NULL OR ${t.usageCount} <= ${t.usageLimit}`),
  ]
);

/* ------------------------------------------------------------------ *
 *  Store settings
 * ------------------------------------------------------------------ */

/**
 * Operator-editable policy, one row per setting.
 *
 * Shipping and tax used to live only in environment variables, on the
 * reasoning that they are deployment-wide and should be auditable in version
 * control. That holds for a store whose rates never move. It does not hold
 * for GST: an Indian seller crosses the registration threshold mid-trading
 * and has to start charging on a specific date, and "redeploy the site" is
 * the wrong answer to "we registered this morning".
 *
 * So the value moves here and the environment becomes the fallback. Nothing
 * is guessed in either place — an unset setting and an unset variable both
 * leave the policy unconfigured, and checkout still refuses to price rather
 * than inventing a rate.
 *
 * Every write is audited, because this is the number that decides how much
 * tax a customer is charged.
 */
export const storeSettings = pgTable('store_settings', {
  key: varchar('key', { length: 64 }).primaryKey(),
  value: jsonb('value').notNull(),
  updatedBy: uuid('updated_by').references(() => users.id, { onDelete: 'set null' }),
  ...timestamps,
});

/* ------------------------------------------------------------------ *
 *  Reviews
 * ------------------------------------------------------------------ */

export const reviewStatusEnum = pgEnum('review_status', ['pending', 'published', 'rejected']);

export const reviews = pgTable(
  'reviews',
  {
    id: primaryId(),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    variantId: uuid('variant_id').references(() => productVariants.id, { onDelete: 'set null' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** Links the review to a delivered line item — this is what "verified" means. */
    orderId: uuid('order_id').references(() => orders.id, { onDelete: 'set null' }),
    rating: smallint('rating').notNull(),
    title: varchar('title', { length: 200 }),
    body: text('body'),
    status: reviewStatusEnum('status').notNull().default('pending'),
    helpfulCount: integer('helpful_count').notNull().default(0),
    ...timestamps,
  },
  (t) => [
    // One review per customer per product, enforced by the database.
    uniqueIndex('reviews_user_product_uq').on(t.userId, t.productId),
    index('reviews_product_status_idx').on(t.productId, t.status),
    check('reviews_rating_range', sql`${t.rating} BETWEEN 1 AND 5`),
  ]
);

export const reviewImages = pgTable(
  'review_images',
  {
    id: primaryId(),
    reviewId: uuid('review_id')
      .notNull()
      .references(() => reviews.id, { onDelete: 'cascade' }),
    url: text('url').notNull(),
    position: integer('position').notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [index('review_images_review_idx').on(t.reviewId)]
);

export const reviewsRelations = relations(reviews, ({ one, many }) => ({
  product: one(products, { fields: [reviews.productId], references: [products.id] }),
  user: one(users, { fields: [reviews.userId], references: [users.id] }),
  images: many(reviewImages),
}));

/* ------------------------------------------------------------------ *
 *  Home page composition
 * ------------------------------------------------------------------ */

/**
 * The kinds of band the home page can be built from.
 *
 * A closed enum rather than free text, because each kind has its own config
 * schema and its own renderer. An unknown kind would be a row the storefront
 * cannot draw, and the honest alternative to refusing it at the database
 * boundary is discovering it at render time on a live page.
 */
export const homeSectionKindEnum = pgEnum('home_section_kind', [
  'hero',
  'category_band',
  'promo_banner',
  'product_grid',
  'spotlight',
  'discover',
  'reviews',
  'feed',
  'editorial',
  'style_pills',
  'marquee',
]);

/**
 * One band on the home page, in order.
 *
 * ── Why a table and not another store_settings row ─────────────────────────
 * The checkout policy and the bundle offer are each a single value an
 * operator edits. This is a list whose length, order and membership all
 * change — a merchandiser adds a second product grid for a sale, moves the
 * feed above the editorial, hides the hero for a week. Rows reorder and
 * delete cleanly; a JSON array in one cell does not, and two people editing
 * different sections would overwrite each other wholesale.
 *
 * ── Why `config` is jsonb and not columns ──────────────────────────────────
 * Because the eleven kinds share almost no fields. A table with every
 * section's columns side by side would be mostly nulls, and adding a kind
 * would mean a migration. The shape is still enforced — one zod schema per
 * kind, applied on the way in and on the way out — so the looseness is in
 * the storage, not in the contract.
 *
 * ── Why an empty table is not an empty page ────────────────────────────────
 * `listHomeSections` falls back to the built-in arrangement when no rows
 * exist. A fresh deployment, or one where someone deletes every row, shows
 * the page it shipped with rather than nothing at all.
 */
export const homeSections = pgTable(
  'home_sections',
  {
    id: primaryId(),
    kind: homeSectionKindEnum('kind').notNull(),
    /** Ascending. Gaps are fine; only the order matters. */
    position: integer('position').notNull().default(0),
    isVisible: boolean('is_visible').notNull().default(true),
    /** Validated against the schema for `kind`, never trusted raw. */
    config: jsonb('config').$type<Record<string, unknown>>().notNull().default({}),
    updatedBy: uuid('updated_by').references(() => users.id, { onDelete: 'set null' }),
    ...timestamps,
  },
  (t) => [
    index('home_sections_order_idx').on(t.position),
    // Drawing order must be total, or two sections with the same position
    // swap places between requests and the page shuffles on reload.
    uniqueIndex('home_sections_position_uq').on(t.position),
  ]
);
