import { relations, sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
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
 * Account record.
 *
 * The authentication identity is a phone number, held in `phone_identities`.
 * This table carries no credential at all: there is no password column, by
 * design, so there is nothing here for a credential-stuffing attack to match
 * and no dormant password path for someone to re-enable later.
 *
 * `email` is optional contact data only. It is never required to register or
 * sign in and is never an authentication factor.
 */
export const users = pgTable(
  'users',
  {
    id: primaryId(),
    /**
     * The Clerk identity this account is linked to.
     *
     * ── Why authentication moved out but the user row did not ──────────────
     * Clerk answers "who is this person". Everything else about them — their
     * orders, their addresses, their bag, and critically their roles and
     * permissions — is relational data that belongs in this database and is
     * referenced by foreign keys from eight other tables. Replacing the user
     * row would mean rewriting all of it; linking to it costs one column.
     *
     * Nullable, because the accounts that predate Clerk have no Clerk
     * identity and must keep working. Unique where present, because two
     * local users claiming one Clerk identity means one person's orders
     * appear in another person's history.
     */
    clerkUserId: varchar('clerk_user_id', { length: 64 }),
    /** Optional contact address. Not an authentication identity. */
    email: varchar('email', { length: 320 }),
    status: userStatusEnum('status').notNull().default('active'),
    emailVerifiedAt: timestamp('email_verified_at', { withTimezone: true, mode: 'date' }),
    lastLoginAt: timestamp('last_login_at', { withTimezone: true, mode: 'date' }),
    ...timestamps,
    deletedAt: deletedAt(),
  },
  (t) => [
    // Unique only where present: most accounts will never supply an email.
    uniqueIndex('users_email_lower_uq')
      .on(sql`lower(${t.email})`)
      .where(sql`${t.email} IS NOT NULL`),
    uniqueIndex('users_clerk_id_uq')
      .on(t.clerkUserId)
      .where(sql`${t.clerkUserId} IS NOT NULL`),
    index('users_status_idx').on(t.status),
  ]
);

/**
 * Phone identity — the primary authentication identity.
 *
 * `phoneE164` is the normalised form (+<country><national>, digits only) and
 * carries a UNIQUE constraint. That single constraint is what guarantees the
 * business rule "one phone number must not create multiple accounts", even
 * when two verification requests for a brand-new number arrive at the same
 * instant: the database arbitrates, not application code.
 *
 * The raw input is deliberately not stored. "+91 98765 43210",
 * "09876543210" and "+919876543210" are one identity, and keeping the raw
 * string invites a second, un-normalised lookup path.
 */
export const phoneIdentities = pgTable(
  'phone_identities',
  {
    id: primaryId(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** E.164, e.g. +919876543210. Max 15 digits per the standard, plus '+'. */
    phoneE164: varchar('phone_e164', { length: 16 }).notNull(),
    /** ISO 3166-1 alpha-2, kept for formatting and regional policy. */
    countryCode: varchar('country_code', { length: 2 }).notNull(),
    verifiedAt: timestamp('verified_at', { withTimezone: true, mode: 'date' }),
    isPrimary: boolean('is_primary').notNull().default(true),
    lastLoginAt: timestamp('last_login_at', { withTimezone: true, mode: 'date' }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('phone_identities_e164_uq').on(t.phoneE164),
    index('phone_identities_user_idx').on(t.userId),
    // At most one primary number per account.
    uniqueIndex('phone_identities_one_primary_uq')
      .on(t.userId)
      .where(sql`${t.isPrimary} = true`),
    check('phone_identities_e164_format', sql`${t.phoneE164} ~ '^\\+[1-9][0-9]{6,14}$'`),
  ]
);

export const otpPurposeEnum = pgEnum('otp_purpose', ['login', 'account_recovery', 'step_up']);

/**
 * SMS delivery lifecycle.
 *
 * These five states exist because the previous free-text column conflated
 * "the gateway accepted our API call" with "the customer received an SMS".
 * They are not the same event, they can be minutes apart, and they can
 * disagree — a carrier may drop a message the gateway happily accepted.
 *
 *   pending           challenge created; not yet handed to a provider
 *   provider_accepted provider returned a request id. NOT delivered.
 *   delivered         a delivery report confirmed handset receipt
 *   failed            provider rejected it, or a report said it failed
 *   unknown           accepted, but no report arrived within the DLR window
 *
 * `unknown` is a deliberate terminal state rather than leaving a row stuck in
 * `provider_accepted` forever: "we never found out" is a real outcome and
 * support needs to be able to see it.
 */
export const smsDeliveryStatusEnum = pgEnum('sms_delivery_status', [
  'pending',
  'provider_accepted',
  'delivered',
  'failed',
  'unknown',
]);

/**
 * One-time passcode challenge.
 *
 * The code itself is never stored. What is stored is an HMAC-SHA256 digest
 * keyed with a server-side pepper (AUTH_SECRET) that lives outside the
 * database. A plain SHA-256 of a six-digit code is brute-forceable from a
 * database dump in microseconds; the pepper means a dump alone is not enough.
 *
 * A slow KDF is deliberately NOT used here. The entropy of a 6-digit code is
 * tiny no matter how slowly it is hashed, so the real defences are the short
 * expiry, the attempt ceiling and the rate limiter. Making verification
 * expensive would only hand an attacker a CPU-exhaustion vector on an
 * unauthenticated endpoint.
 *
 * Challenges are keyed by phone number rather than by user, because a login
 * request for an unregistered number must behave identically to one for a
 * registered number — otherwise the endpoint is an account-existence oracle.
 */
export const otpChallenges = pgTable(
  'otp_challenges',
  {
    id: primaryId(),
    phoneE164: varchar('phone_e164', { length: 16 }).notNull(),
    purpose: otpPurposeEnum('purpose').notNull().default('login'),
    /** HMAC-SHA256(code, AUTH_SECRET) as hex. Never the code. */
    codeHash: varchar('code_hash', { length: 64 }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'date' }).notNull(),
    consumedAt: timestamp('consumed_at', { withTimezone: true, mode: 'date' }),
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(5),
    /** Set when the attempt ceiling is hit, so the row cannot be revived. */
    lockedAt: timestamp('locked_at', { withTimezone: true, mode: 'date' }),
    requestIp: varchar('request_ip', { length: 45 }),
    userAgent: text('user_agent'),
    deliveryStatus: smsDeliveryStatusEnum('delivery_status').notNull().default('pending'),
    deliveryProvider: varchar('delivery_provider', { length: 40 }),
    /** Provider correlation id; the key delivery reports arrive under. */
    providerMessageId: varchar('provider_message_id', { length: 128 }),
    /** When the provider accepted the request — not when it was delivered. */
    providerAcceptedAt: timestamp('provider_accepted_at', { withTimezone: true, mode: 'date' }),
    /** Handset receipt, set only by a delivery report. */
    deliveredAt: timestamp('delivered_at', { withTimezone: true, mode: 'date' }),
    deliveryFailedAt: timestamp('delivery_failed_at', { withTimezone: true, mode: 'date' }),
    deliveryFailureReason: varchar('delivery_failure_reason', { length: 200 }),
    /**
     * Timestamp of the delivery event last applied. Reports can arrive out of
     * order, so an older event must not overwrite a newer one.
     */
    deliveryUpdatedAt: timestamp('delivery_updated_at', { withTimezone: true, mode: 'date' }),
    createdAt: createdAt(),
  },
  (t) => [
    // Cooldown and "latest active challenge" lookups.
    index('otp_challenges_phone_created_idx').on(t.phoneE164, t.createdAt),
    // Only rows that can still be verified — keeps the hot path index small.
    index('otp_challenges_active_idx')
      .on(t.phoneE164, t.expiresAt)
      .where(sql`${t.consumedAt} IS NULL AND ${t.lockedAt} IS NULL`),
    index('otp_challenges_expiry_idx').on(t.expiresAt),
    // Delivery reports arrive keyed by the provider's request id.
    index('otp_challenges_provider_message_idx')
      .on(t.providerMessageId)
      .where(sql`${t.providerMessageId} IS NOT NULL`),
    // Drives the sweeper that retires challenges no report ever arrived for.
    index('otp_challenges_awaiting_dlr_idx')
      .on(t.deliveryStatus, t.createdAt)
      .where(sql`${t.deliveryStatus} = 'provider_accepted'`),
    check('otp_challenges_attempts_bounded', sql`${t.attempts} <= ${t.maxAttempts}`),
  ]
);

/**
 * Delivery reports received from an SMS provider.
 *
 * Append-only and kept separate from `otp_challenges` on purpose:
 *
 *  - A report may arrive for a request id we do not recognise (a message sent
 *    by another system sharing the account, or a forgery). Those are recorded
 *    for forensics without being allowed to touch a challenge row.
 *  - Providers retry. `eventFingerprint` is UNIQUE, so a replayed event is a
 *    no-op insert rather than a double state transition.
 *  - Reports are evidence. Keeping the raw event lets us reconstruct what a
 *    provider actually claimed, separately from what we concluded.
 *
 * No OTP value is ever written here. The Fast2SMS DLR payload does not carry
 * message text, and our own correlation fields carry an id and an HMAC — never
 * the code.
 */
export const smsDeliveryReports = pgTable(
  'sms_delivery_reports',
  {
    id: primaryId(),
    provider: varchar('provider', { length: 40 }).notNull(),
    /** Provider's request id. Not a foreign key — unknown ids are kept. */
    providerMessageId: varchar('provider_message_id', { length: 128 }).notNull(),
    challengeId: uuid('challenge_id').references(() => otpChallenges.id, {
      onDelete: 'set null',
    }),
    /** Verbatim provider status, e.g. "delivered" | "failed". */
    rawStatus: varchar('raw_status', { length: 40 }).notNull(),
    status: smsDeliveryStatusEnum('status').notNull(),
    statusDescription: varchar('status_description', { length: 300 }),
    failureReason: varchar('failure_reason', { length: 300 }),
    deliveryAttempt: integer('delivery_attempt'),
    /** Provider's retry counter for the webhook POST itself. */
    postAttempt: integer('post_attempt'),
    /** Provider-reported event time; the ordering key. */
    eventAt: timestamp('event_at', { withTimezone: true, mode: 'date' }),
    /**
     * Hash of the identifying fields. UNIQUE, so a retried or replayed webhook
     * cannot be applied twice.
     */
    eventFingerprint: varchar('event_fingerprint', { length: 64 }).notNull(),
    /** True when the per-message HMAC in udf2 verified. */
    authenticated: boolean('authenticated').notNull().default(false),
    /** Whether this event actually changed the challenge's state. */
    applied: boolean('applied').notNull().default(false),
    ignoredReason: varchar('ignored_reason', { length: 80 }),
    sourceIp: varchar('source_ip', { length: 45 }),
    /** Scrubbed copy of the event for forensics. */
    payload: jsonb('payload').$type<Record<string, unknown>>(),
    receivedAt: createdAt(),
  },
  (t) => [
    uniqueIndex('sms_delivery_reports_fingerprint_uq').on(t.eventFingerprint),
    index('sms_delivery_reports_message_idx').on(t.providerMessageId, t.receivedAt),
    index('sms_delivery_reports_challenge_idx').on(t.challengeId),
    index('sms_delivery_reports_unmatched_idx')
      .on(t.receivedAt)
      .where(sql`${t.challengeId} IS NULL`),
  ]
);

export const authEventTypeEnum = pgEnum('auth_event_type', [
  'otp_requested',
  'otp_send_failed',
  'otp_verified',
  'otp_rejected',
  'otp_rate_limited',
  'account_created',
  'session_created',
  'session_revoked',
  'role_granted',
  'role_revoked',
]);

/**
 * Authentication audit trail. Append-only.
 *
 * Separate from `audit_logs` (which records privileged business actions)
 * because this stream has a different retention policy, a different access
 * policy, and is written on paths where there is no authenticated actor yet.
 *
 * The phone number is stored so that an operator can investigate an attack on
 * a specific number; the OTP never is.
 */
export const authEvents = pgTable(
  'auth_events',
  {
    id: primaryId(),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    phoneE164: varchar('phone_e164', { length: 16 }),
    eventType: authEventTypeEnum('event_type').notNull(),
    success: boolean('success').notNull(),
    reason: varchar('reason', { length: 120 }),
    ip: varchar('ip', { length: 45 }),
    userAgent: text('user_agent'),
    correlationId: varchar('correlation_id', { length: 64 }),
    metadata: jsonb('metadata').$type<Record<string, unknown>>(),
    createdAt: createdAt(),
  },
  (t) => [
    index('auth_events_user_idx').on(t.userId, t.createdAt),
    index('auth_events_phone_idx').on(t.phoneE164, t.createdAt),
    index('auth_events_type_idx').on(t.eventType, t.createdAt),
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
    grantedBy: uuid('granted_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.roleId] }),
    index('user_roles_role_idx').on(t.roleId),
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
    /** Indian addresses are routinely found by landmark rather than number. */
    landmark: varchar('landmark', { length: 200 }),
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
  phones: many(phoneIdentities),
  sessions: many(sessions),
  roles: many(userRoles),
  addresses: many(addresses),
}));

export const phoneIdentitiesRelations = relations(phoneIdentities, ({ one }) => ({
  user: one(users, { fields: [phoneIdentities.userId], references: [users.id] }),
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
