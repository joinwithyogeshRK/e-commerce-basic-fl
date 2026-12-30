import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { getDb } from '@/core/db/client';
import { users, userRoles, roles } from '@/modules/identity/schema';
import { principalForClerkUser } from '@/core/security/clerk-identity';
import { ROLES } from '@/core/security/rbac';
import { ensureRoles, teardown } from '../helpers/db';

/**
 * The bridge, against a real Clerk identity.
 *
 * ── Why this is separate from the unit-ish tests ───────────────────────────
 * Those use invented Clerk ids, which proves the mapping logic and nothing
 * about Clerk. This one creates an actual user through Clerk's Backend API
 * and feeds the real identity through, so the shape Clerk hands us is the
 * shape that was tested.
 *
 * Skipped when no secret key is present, because that is a legitimate state
 * — Clerk is optional — and a test that fails for want of a third party's
 * credentials is a test nobody can run.
 */

const SECRET = process.env.CLERK_SECRET_KEY;
const live = SECRET ? describe : describe.skip;

let clerkUserId: string | null = null;
let email: string | null = null;

async function clerk(path: string, init?: RequestInit) {
  const res = await fetch(`https://api.clerk.com/v1${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${SECRET}`,
      'content-type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
  if (!res.ok) throw new Error(`Clerk ${path} → ${res.status} ${await res.text()}`);
  return res.json();
}

live('a real Clerk identity maps onto a local account', () => {
  beforeAll(async () => {
    await ensureRoles();
    email = `atlasco-bridge-${Date.now().toString().slice(-8)}@example.com`;
    const created = await clerk('/users', {
      method: 'POST',
      body: JSON.stringify({
        email_address: [email],
        password: `Br1dge!${Date.now().toString().slice(-6)}`,
        skip_password_checks: true,
      }),
    });
    clerkUserId = created.id;
  }, 60_000);

  afterAll(async () => {
    // Remove the Clerk user and the local row it created, so a test run
    // leaves neither system holding a fixture.
    if (clerkUserId) {
      await clerk(`/users/${clerkUserId}`, { method: 'DELETE' }).catch(() => {});
      await getDb().delete(users).where(eq(users.clerkUserId, clerkUserId));
    }
    await teardown();
  }, 60_000);

  it('creates a linked local account with the customer role', async () => {
    expect(clerkUserId).toBeTruthy();

    const principal = await principalForClerkUser({
      clerkUserId: clerkUserId!,
      email,
      phoneE164: null,
    });

    expect(principal.userId).toBeTruthy();
    expect(principal.email).toBe(email);
    // No phone anywhere, and that is fine — it is not a sign-in factor.
    expect(principal.phoneE164).toBeNull();
    expect(principal.roles).toEqual([ROLES.CUSTOMER]);

    const [row] = await getDb()
      .select({ clerkUserId: users.clerkUserId, status: users.status })
      .from(users)
      .where(eq(users.id, principal.userId));
    expect(row.clerkUserId).toBe(clerkUserId);
    expect(row.status).toBe('active');

    const granted = await getDb()
      .select({ key: roles.key })
      .from(userRoles)
      .innerJoin(roles, eq(roles.id, userRoles.roleId))
      .where(eq(userRoles.userId, principal.userId));
    expect(granted.map((r) => r.key)).toEqual([ROLES.CUSTOMER]);
  }, 60_000);

  it('is idempotent — signing in again finds the same account', async () => {
    const a = await principalForClerkUser({ clerkUserId: clerkUserId!, email, phoneE164: null });
    const b = await principalForClerkUser({ clerkUserId: clerkUserId!, email, phoneE164: null });
    expect(b.userId).toBe(a.userId);
  }, 60_000);
});
