import { relations } from 'drizzle-orm';
import {
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { createdAt, primaryId, timestamps } from '@/core/db/types';
import { users } from '@/modules/identity/schema';

export const sellerStatusEnum = pgEnum('seller_status', [
  'draft',
  'pending_review',
  'active',
  'suspended',
  'rejected',
  'closed',
]);

/**
 * A seller account. Every catalog and order row is attributable to exactly one
 * seller, which is the anchor for tenant isolation: no query in the seller
 * application may run without a sellerId predicate.
 */
export const sellers = pgTable(
  'sellers',
  {
    id: primaryId(),
    /** Account that owns this seller. Staff access is granted via user_roles. */
    ownerUserId: uuid('owner_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    slug: varchar('slug', { length: 140 }).notNull(),
    displayName: varchar('display_name', { length: 200 }).notNull(),
    legalName: varchar('legal_name', { length: 255 }),
    supportEmail: varchar('support_email', { length: 320 }),
    supportPhone: varchar('support_phone', { length: 32 }),
    status: sellerStatusEnum('status').notNull().default('draft'),
    /** Platform commission in basis points — integer, never a float. */
    commissionBps: integer('commission_bps').notNull().default(1000),
    approvedAt: timestamp('approved_at', { withTimezone: true, mode: 'date' }),
    suspendedAt: timestamp('suspended_at', { withTimezone: true, mode: 'date' }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('sellers_slug_uq').on(t.slug),
    index('sellers_owner_idx').on(t.ownerUserId),
    index('sellers_status_idx').on(t.status),
  ]
);

/** Append-only transition log — who changed a seller's standing, and why. */
export const sellerStatusHistory = pgTable(
  'seller_status_history',
  {
    id: primaryId(),
    sellerId: uuid('seller_id')
      .notNull()
      .references(() => sellers.id, { onDelete: 'cascade' }),
    fromStatus: sellerStatusEnum('from_status'),
    toStatus: sellerStatusEnum('to_status').notNull(),
    reason: text('reason'),
    actorUserId: uuid('actor_user_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  (t) => [index('seller_status_history_seller_idx').on(t.sellerId, t.createdAt)]
);

export const sellersRelations = relations(sellers, ({ one, many }) => ({
  owner: one(users, { fields: [sellers.ownerUserId], references: [users.id] }),
  statusHistory: many(sellerStatusHistory),
}));
