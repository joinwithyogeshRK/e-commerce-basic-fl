import { and, asc, desc, eq, isNull, sql } from 'drizzle-orm';
import { getDb, type Executor, type Tx } from '@/core/db/client';
import { withTransaction } from '@/core/db/transaction';
import { AppError } from '@/core/errors/app-error';
import { log } from '@/core/observability/context';
import { recordAudit } from '@/modules/platform/audit-service';
import { addresses } from './schema';
import type { CreateAddressInput, UpdateAddressInput } from './address-validation';

/**
 * Customer delivery addresses.
 *
 * Ownership is ALWAYS the `userId` the caller passes, which every route
 * derives from the verified session. No function here accepts an owner from
 * a request body, and every lookup is scoped by `user_id`, so there is no
 * code path where naming someone else's address id reaches their data — a
 * wrong id simply returns "not found", which is also what it tells an
 * attacker probing for valid ids.
 *
 * Addresses are soft-deleted. An order snapshots its delivery address as
 * JSON at placement, so a past order never depends on this table — but
 * keeping the row means a customer's address history stays intelligible.
 */

const MAX_ADDRESSES = 20;

export type AddressRow = typeof addresses.$inferSelect;

/** Scoped lookup. The user id is part of the predicate, never a later check. */
export async function getAddress(
  userId: string,
  addressId: string,
  exec: Executor = getDb()
): Promise<AddressRow | null> {
  const db = exec as ReturnType<typeof getDb>;
  const [row] = await db
    .select()
    .from(addresses)
    .where(
      and(
        eq(addresses.id, addressId),
        eq(addresses.userId, userId),
        isNull(addresses.deletedAt)
      )
    )
    .limit(1);
  return row ?? null;
}

export async function listAddresses(
  userId: string,
  exec: Executor = getDb()
): Promise<AddressRow[]> {
  const db = exec as ReturnType<typeof getDb>;
  return db
    .select()
    .from(addresses)
    .where(and(eq(addresses.userId, userId), isNull(addresses.deletedAt)))
    .orderBy(desc(addresses.isDefault), asc(addresses.createdAt));
}

/**
 * Clears any existing default before setting a new one.
 *
 * The partial unique index `addresses_one_default_per_type_uq` makes two
 * defaults impossible, so this is not belt-and-braces — without it the insert
 * would simply fail.
 */
async function clearDefault(userId: string, type: string, tx: Tx): Promise<void> {
  await tx
    .update(addresses)
    .set({ isDefault: false, updatedAt: new Date() })
    .where(
      and(
        eq(addresses.userId, userId),
        eq(addresses.type, type as 'shipping'),
        eq(addresses.isDefault, true),
        isNull(addresses.deletedAt)
      )
    );
}

export async function createAddress(
  userId: string,
  input: CreateAddressInput
): Promise<AddressRow> {
  return withTransaction(
    async (tx) => {
      const [{ count }] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(addresses)
        .where(and(eq(addresses.userId, userId), isNull(addresses.deletedAt)));

      if (Number(count) >= MAX_ADDRESSES) {
        throw AppError.validation(
          `You can save up to ${MAX_ADDRESSES} addresses. Delete one before adding another.`
        );
      }

      // The first address a customer saves becomes their default, because a
      // customer with exactly one address and no default is a checkout that
      // asks a pointless question.
      const isFirst = Number(count) === 0;
      const makeDefault = input.isDefault || isFirst;

      if (makeDefault) await clearDefault(userId, input.type, tx);

      const [row] = await tx
        .insert(addresses)
        .values({
          userId,
          type: input.type,
          fullName: input.fullName,
          phone: input.phone,
          line1: input.line1,
          line2: input.line2 ?? null,
          landmark: input.landmark ?? null,
          city: input.city,
          state: input.state,
          postalCode: input.postalCode,
          countryCode: input.countryCode,
          isDefault: makeDefault,
        })
        .returning();

      await recordAudit(
        {
          action: 'identity.address.created',
          resourceType: 'address',
          resourceId: row.id,
          changes: { city: row.city, postalCode: row.postalCode, isDefault: row.isDefault },
        },
        tx
      );

      log().info('address.created', { addressId: row.id, isDefault: row.isDefault });
      return row;
    },
    { name: 'identity.createAddress' }
  );
}

export async function updateAddress(
  userId: string,
  addressId: string,
  input: UpdateAddressInput
): Promise<AddressRow> {
  return withTransaction(
    async (tx) => {
      const existing = await getAddress(userId, addressId, tx);
      if (!existing) throw AppError.notFound('address');

      if (input.isDefault === true) await clearDefault(userId, existing.type, tx);

      const values: Record<string, unknown> = { updatedAt: new Date() };
      for (const key of [
        'fullName',
        'phone',
        'line1',
        'line2',
        'landmark',
        'city',
        'state',
        'postalCode',
        'countryCode',
        'isDefault',
      ] as const) {
        if (input[key] !== undefined) values[key] = input[key];
      }

      const [row] = await tx
        .update(addresses)
        .set(values)
        // Scoped again on userId: the read above and this write are separate
        // statements, and the predicate must not rely on that read alone.
        .where(and(eq(addresses.id, addressId), eq(addresses.userId, userId)))
        .returning();

      await recordAudit(
        {
          action: 'identity.address.updated',
          resourceType: 'address',
          resourceId: addressId,
          changes: { fields: Object.keys(values).filter((k) => k !== 'updatedAt') },
        },
        tx
      );

      return row;
    },
    { name: 'identity.updateAddress' }
  );
}

/**
 * Soft-deletes an address.
 *
 * Past orders are unaffected: each one holds its own JSON snapshot of the
 * address it shipped to, so deleting the saved copy cannot rewrite history.
 *
 * Deleting the default promotes the next address, so a customer is never
 * left with saved addresses and no default.
 */
export async function deleteAddress(
  userId: string,
  addressId: string
): Promise<{ deleted: boolean }> {
  return withTransaction(
    async (tx) => {
      const existing = await getAddress(userId, addressId, tx);
      if (!existing) return { deleted: false };

      await tx
        .update(addresses)
        .set({ deletedAt: new Date(), isDefault: false, updatedAt: new Date() })
        .where(and(eq(addresses.id, addressId), eq(addresses.userId, userId)));

      if (existing.isDefault) {
        const [next] = await tx
          .select({ id: addresses.id })
          .from(addresses)
          .where(
            and(
              eq(addresses.userId, userId),
              eq(addresses.type, existing.type),
              isNull(addresses.deletedAt)
            )
          )
          .orderBy(asc(addresses.createdAt))
          .limit(1);

        if (next) {
          await tx
            .update(addresses)
            .set({ isDefault: true, updatedAt: new Date() })
            .where(eq(addresses.id, next.id));
        }
      }

      await recordAudit(
        {
          action: 'identity.address.deleted',
          resourceType: 'address',
          resourceId: addressId,
          changes: { wasDefault: existing.isDefault },
        },
        tx
      );

      return { deleted: true };
    },
    { name: 'identity.deleteAddress' }
  );
}

export async function setDefaultAddress(
  userId: string,
  addressId: string
): Promise<AddressRow> {
  return withTransaction(
    async (tx) => {
      const existing = await getAddress(userId, addressId, tx);
      if (!existing) throw AppError.notFound('address');

      await clearDefault(userId, existing.type, tx);

      const [row] = await tx
        .update(addresses)
        .set({ isDefault: true, updatedAt: new Date() })
        .where(and(eq(addresses.id, addressId), eq(addresses.userId, userId)))
        .returning();

      await recordAudit(
        {
          action: 'identity.address.default_set',
          resourceType: 'address',
          resourceId: addressId,
          changes: {},
        },
        tx
      );

      return row;
    },
    { name: 'identity.setDefaultAddress' }
  );
}

/**
 * The immutable copy stored on an order.
 *
 * Plain JSON rather than a foreign key, so a later edit or deletion of the
 * saved address cannot change what a past order says it shipped to.
 * `addressId` is kept for support lookups only and is never read back as the
 * delivery address.
 */
export function toAddressSnapshot(address: AddressRow): Record<string, unknown> {
  return {
    addressId: address.id,
    fullName: address.fullName,
    phone: address.phone,
    line1: address.line1,
    line2: address.line2,
    landmark: address.landmark,
    city: address.city,
    state: address.state,
    postalCode: address.postalCode,
    countryCode: address.countryCode,
    snapshotAt: new Date().toISOString(),
  };
}
