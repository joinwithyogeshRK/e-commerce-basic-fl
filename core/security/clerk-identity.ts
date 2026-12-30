import { and, eq, isNull, sql } from 'drizzle-orm';
import { getDb, type Executor } from '@/core/db/client';
import { AppError } from '@/core/errors/app-error';
import { log } from '@/core/observability/context';
import { withTransaction } from '@/core/db/transaction';
import { ROLES } from '@/core/security/rbac';
import type { SessionPrincipal } from '@/core/security/session';
import {
  permissions,
  phoneIdentities,
  rolePermissions,
  roles,
  userProfiles,
  userRoles,
  users,
} from '@/modules/identity/schema';

/**
 * Clerk identities, mapped onto local accounts.
 *
 * ── The division of labour ─────────────────────────────────────────────────
 * Clerk answers "who is this person". This database answers everything else
 * about them — their orders, addresses, bag, and critically their roles and
 * permissions. Eight tables carry a foreign key to `users.id`, so replacing
 * the user row would mean rewriting all of them. Linking to it costs one
 * column and leaves the authorisation model exactly where it was.
 *
 * ── Why authorisation is NOT read from Clerk ───────────────────────────────
 * Clerk can hold public metadata, and it would be convenient to put a role
 * in it. It is also editable from the Clerk dashboard by anyone with access
 * to that account, and it travels in a token the browser holds. Roles decide
 * who can refund an order and who can read every customer's address, so they
 * stay in a table only the server writes to — exactly where they are today.
 *
 * ── Why a user is provisioned on first request, not by webhook ─────────────
 * A webhook is a second moving part that can be late, and a customer who
 * signs up and is immediately unknown to the shop is worse than a row
 * created a few milliseconds late. Clerk's session is already proof of
 * identity by the time a request arrives; the row is created from it, once,
 * and found thereafter.
 */

/** What Clerk tells us about the signed-in person. */
export type ClerkIdentity = {
  clerkUserId: string;
  email: string | null;
  phoneE164: string | null;
};

/**
 * Finds the local account for a Clerk identity, creating it on first sight.
 *
 * ── Why an existing email is adopted rather than duplicated ────────────────
 * Nine accounts predate Clerk. If one of those customers signs up with the
 * same email, two rows would claim one person and their order history would
 * split. So an unlinked account with that email is adopted — linked to the
 * Clerk id rather than shadowed by a new row.
 *
 * It is deliberately narrow: only an account with no Clerk id already, and
 * only on an exact lowercase email match. Clerk verifies the address before
 * it reaches us, which is what makes the match safe to act on.
 */
export async function resolveLocalUser(
  identity: ClerkIdentity,
  exec?: Executor
): Promise<{ userId: string; created: boolean }> {
  const run = async (tx: Executor) => {
    const db = tx as ReturnType<typeof getDb>;

    const [linked] = await db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.clerkUserId, identity.clerkUserId), isNull(users.deletedAt)))
      .limit(1);

    if (linked) return { userId: linked.id, created: false };

    if (identity.email) {
      const [adoptable] = await db
        .select({ id: users.id })
        .from(users)
        .where(
          and(
            sql`lower(${users.email}) = lower(${identity.email})`,
            isNull(users.clerkUserId),
            isNull(users.deletedAt)
          )
        )
        .limit(1);

      if (adoptable) {
        await db
          .update(users)
          .set({ clerkUserId: identity.clerkUserId, lastLoginAt: new Date(), updatedAt: new Date() })
          .where(eq(users.id, adoptable.id));

        log().info('auth.clerk_account_adopted', { userId: adoptable.id });
        return { userId: adoptable.id, created: false };
      }
    }

    /**
     * ── Why this is a try/catch and not ON CONFLICT ──────────────────────
     * The unique index is partial — unique only where `clerk_user_id` is not
     * null, so the nulls on pre-Clerk accounts do not collide. Postgres will
     * not match a partial index from `ON CONFLICT (column)`, and a
     * `DO NOTHING` with no target at all is worse: it would also swallow an
     * email collision and report it as "account vanished".
     *
     * So the insert is allowed to fail and only the one race we expect is
     * recovered from. Anything else surfaces.
     */
    /**
     * The insert runs inside a SAVEPOINT.
     *
     * Postgres aborts the entire transaction on any statement error, so a
     * plain try/catch cannot recover: the SELECT that looks for the race
     * winner fails too, with "current transaction is aborted". A nested
     * transaction emits a savepoint, so only the failed insert is rolled
     * back and the connection stays usable.
     */
    let created: { id: string } | undefined;
    try {
      created = await db.transaction(async (sp) =>
        sp
          .insert(users)
          .values({
            clerkUserId: identity.clerkUserId,
            email: identity.email,
            emailVerifiedAt: identity.email ? new Date() : null,
            status: 'active',
            lastLoginAt: new Date(),
          })
          .returning({ id: users.id })
          .then((rows) => rows[0])
      );
    } catch (error) {
      const [winner] = await db
        .select({ id: users.id })
        .from(users)
        .where(eq(users.clerkUserId, identity.clerkUserId))
        .limit(1);

      // A concurrent first request won. Adopt its row.
      if (winner) return { userId: winner.id, created: false };

      // Something else — most likely the email already belongs to an account
      // linked to a different Clerk identity. Say so rather than inventing a
      // reason.
      log().error('auth.clerk_provision_failed', {
        clerkUserId: identity.clerkUserId,
        error: error instanceof Error ? error.message : String(error),
      });
      throw AppError.conflict(
        'That email address is already used by another account on this shop.'
      );
    }

    if (!created) throw AppError.internal('Clerk account provisioning returned no row');

    await db.insert(userProfiles).values({ userId: created.id }).onConflictDoNothing();

    /**
     * Role assignment is server-controlled and hard-coded to `customer`.
     * Nothing from Clerk influences it — not metadata, not a claim, not the
     * email domain — so self-granting admin is not expressible.
     */
    const [customerRole] = await db
      .select({ id: roles.id })
      .from(roles)
      .where(eq(roles.key, ROLES.CUSTOMER))
      .limit(1);

    if (customerRole) {
      await db
        .insert(userRoles)
        .values({ userId: created.id, roleId: customerRole.id })
        .onConflictDoNothing();
    }

    log().info('auth.clerk_account_created', { userId: created.id });
    return { userId: created.id, created: true };
  };

  return exec ? run(exec) : withTransaction(run, { name: 'auth.resolveClerkUser' });
}

/**
 * Builds the principal every guard and route already expects.
 *
 * Deliberately the same shape `resolveSession` returns, so nothing
 * downstream can tell which door the request came through. `sessionId` is
 * the Clerk id prefixed, because the field is used for logging and must not
 * be mistaken for a row in `sessions`.
 */
export async function principalForClerkUser(
  identity: ClerkIdentity,
  exec: Executor = getDb()
): Promise<SessionPrincipal> {
  const { userId } = await resolveLocalUser(identity, exec);
  const db = exec as ReturnType<typeof getDb>;

  const rows = await db
    .select({
      userId: users.id,
      email: users.email,
      status: users.status,
      phoneE164: phoneIdentities.phoneE164,
      roleKey: roles.key,
      permissionKey: permissions.key,
    })
    .from(users)
    .leftJoin(
      phoneIdentities,
      and(eq(phoneIdentities.userId, users.id), eq(phoneIdentities.isPrimary, true))
    )
    .leftJoin(userRoles, eq(userRoles.userId, users.id))
    .leftJoin(roles, eq(roles.id, userRoles.roleId))
    .leftJoin(rolePermissions, eq(rolePermissions.roleId, roles.id))
    .leftJoin(permissions, eq(permissions.id, rolePermissions.permissionId))
    .where(and(eq(users.id, userId), isNull(users.deletedAt)));

  if (rows.length === 0) throw AppError.unauthenticated('Account not found.');

  const head = rows[0];
  // A suspended account keeps its Clerk session and loses access here, the
  // same way a cookie session does.
  if (head.status !== 'active') throw AppError.forbidden('This account is not active.');

  return {
    sessionId: `clerk:${identity.clerkUserId}`,
    userId: head.userId,
    email: head.email,
    // Clerk's phone if it has one, otherwise the local identity. Phone is no
    // longer an authentication factor — it is a delivery contact, collected
    // at checkout.
    phoneE164: identity.phoneE164 ?? head.phoneE164,
    status: head.status,
    roles: [...new Set(rows.map((r) => r.roleKey).filter((v): v is string => !!v))],
    permissions: new Set(rows.map((r) => r.permissionKey).filter((v): v is string => !!v)),
  };
}
