import { relations, sql } from 'drizzle-orm';
import {
  boolean,
  index,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { createdAt, deletedAt, primaryId, timestamps } from '@/core/db/types';

/* ------------------------------------------------------------------ *
 *  Identity & access
 * ------------------------------------------------------------------ */

export const userStatusEnum = pgEnum('user_status', [
  'pending_verification',
  'active',
  'suspended',
  'closed',
]);

/**
 * Authentication record. Deliberately narrow: credentials and lifecycle only.
 * Personal data lives in `user_profiles` so that PII can be exported, redacted
 * or encrypted independently of the login path.
 */
export const users = pgTable(
  'users',
  {
    id: primaryId(),
    email: varchar('email', { length: 320 }).notNull(),
    /** scrypt digest: `scrypt$N$r$p$salt$hash`. Never a plaintext password. */
    passwordHash: text('password_hash'),
    status: userStatusEnum('status').notNull().default('pending_verification'),
    emailVerifiedAt: timestamp('email_verified_at', { withTimezone: true, mode: 'date' }),
    lastLoginAt: timestamp('last_login_at', { withTimezone: true, mode: 'date' }),
    failedLoginCount: integer('failed_login_count').notNull().default(0),
    lockedUntil: timestamp('locked_until', { withTimezone: true, mode: 'date' }),
    ...timestamps,
    deletedAt: deletedAt(),
  },
  (t) => [
    // Case-insensitive uniqueness: "A@x.com" and "a@x.com" are one account.
    uniqueIndex('users_email_lower_uq').on(sql`lower(${t.email})`),
    index('users_status_idx').on(t.status),
  ]
);

export const userProfiles = pgTable('user_profiles', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  firstName: varchar('first_name', { length: 100 }),
  lastName: varchar('last_name', { length: 100 }),
  phone: varchar('phone', { length: 32 }),
  avatarUrl: text('avatar_url'),
  locale: varchar('locale', { length: 16 }).notNull().default('en-IN'),
  ...timestamps,
});

/**
 * Opaque server-side sessions.
 *
 * The cookie carries a random token; only its SHA-256 digest is stored, so a
 * database leak does not hand an attacker live sessions. Stateful sessions
 * (rather than stateless JWTs) are a deliberate choice for a marketplace:
 * suspending a seller or forcing logout after a password change must take
 * effect immediately, which a self-contained token cannot guarantee.
 */
export const sessions = pgTable(
  'sessions',
  {
    id: primaryId(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: varchar('token_hash', { length: 64 }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'date' }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true, mode: 'date' }),
    ip: varchar('ip', { length: 45 }),
    userAgent: text('user_agent'),
    createdAt: createdAt(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('sessions_token_hash_uq').on(t.tokenHash),
    index('sessions_user_idx').on(t.userId),
    index('sessions_expires_idx').on(t.expiresAt),
  ]
);

/* ------------------------------------------------------------------ *
 *  RBAC
 * ------------------------------------------------------------------ */

/**
 * Roles and permissions are rows, not enum values in code, so that a new
 * permission does not require a deployment. Authorisation is still checked
 * server-side against the session's resolved permission set.
 */
export const roles = pgTable(
  'roles',
  {
    id: primaryId(),
    key: varchar('key', { length: 64 }).notNull(),
    name: varchar('name', { length: 128 }).notNull(),
    description: text('description'),
    /** System roles cannot be renamed or deleted through the admin UI. */
    isSystem: boolean('is_system').notNull().default(false),
    ...timestamps,
  },
  (t) => [uniqueIndex('roles_key_uq').on(t.key)]
);

export const permissions = pgTable(
  'permissions',
  {
    id: primaryId(),
    /** `domain:action` — e.g. `catalog:product.publish`. */
    key: varchar('key', { length: 128 }).notNull(),
    description: text('description'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('permissions_key_uq').on(t.key)]
);

export const rolePermissions = pgTable(
  'role_permissions',
  {
    roleId: uuid('role_id')
      .notNull()
      .references(() => roles.id, { onDelete: 'cascade' }),
    permissionId: uuid('permission_id')
      .notNull()
      .references(() => permissions.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.roleId, t.permissionId] })]
);

export const userRoles = pgTable(
  'user_roles',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    roleId: uuid('role_id')
      .notNull()
      .references(() => roles.id, { onDelete: 'restrict' }),
    /** Scopes a role to one seller account; null means platform-wide. */
    sellerId: uuid('seller_id'),
    grantedBy: uuid('granted_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.roleId] }),
    index('user_roles_role_idx').on(t.roleId),
    index('user_roles_seller_idx').on(t.sellerId),
  ]
);

/* ------------------------------------------------------------------ *
 *  Addresses
 * ------------------------------------------------------------------ */

export const addressTypeEnum = pgEnum('address_type', ['shipping', 'billing']);

export const addresses = pgTable(
  'addresses',
  {
    id: primaryId(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    type: addressTypeEnum('type').notNull().default('shipping'),
    fullName: varchar('full_name', { length: 200 }).notNull(),
    phone: varchar('phone', { length: 32 }).notNull(),
    line1: varchar('line1', { length: 255 }).notNull(),
    line2: varchar('line2', { length: 255 }),
    city: varchar('city', { length: 120 }).notNull(),
    state: varchar('state', { length: 120 }).notNull(),
    postalCode: varchar('postal_code', { length: 24 }).notNull(),
    countryCode: varchar('country_code', { length: 2 }).notNull().default('IN'),
    isDefault: boolean('is_default').notNull().default(false),
    ...timestamps,
    deletedAt: deletedAt(),
  },
  (t) => [
    index('addresses_user_idx').on(t.userId),
    // At most one default shipping address per user, enforced by the database.
    uniqueIndex('addresses_one_default_per_type_uq')
      .on(t.userId, t.type)
      .where(sql`${t.isDefault} = true AND ${t.deletedAt} IS NULL`),
  ]
);

/* ------------------------------------------------------------------ */

export const usersRelations = relations(users, ({ one, many }) => ({
  profile: one(userProfiles, { fields: [users.id], references: [userProfiles.userId] }),
  sessions: many(sessions),
  roles: many(userRoles),
  addresses: many(addresses),
}));

export const sessionsRelations = relations(sessions, ({ one }) => ({
  user: one(users, { fields: [sessions.userId], references: [users.id] }),
}));

export const userRolesRelations = relations(userRoles, ({ one }) => ({
  user: one(users, { fields: [userRoles.userId], references: [users.id] }),
  role: one(roles, { fields: [userRoles.roleId], references: [roles.id] }),
}));

export const rolesRelations = relations(roles, ({ many }) => ({
  permissions: many(rolePermissions),
  users: many(userRoles),
}));

export const rolePermissionsRelations = relations(rolePermissions, ({ one }) => ({
  role: one(roles, { fields: [rolePermissions.roleId], references: [roles.id] }),
  permission: one(permissions, {
    fields: [rolePermissions.permissionId],
    references: [permissions.id],
  }),
}));
