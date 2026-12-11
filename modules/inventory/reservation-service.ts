import { and, eq, inArray, lte, sql } from 'drizzle-orm';
import { getDb, type Executor, type Tx } from '@/core/db/client';
import { withTransaction } from '@/core/db/transaction';
import {
  inventory,
  inventoryMovements,
  inventoryReservations,
} from '@/modules/inventory/schema';
import { AppError } from '@/core/errors/app-error';
import { uuidv7 } from '@/core/ids';
import { log } from '@/core/observability/context';
import { err, ok, type Result } from '@/core/result';

/**
 * Inventory reservation.
 *
 * ── The race ────────────────────────────────────────────────────────────────
 * One unit left; two customers check out at the same instant. A read-then-write
 * ("SELECT available; if enough, UPDATE") is wrong at every isolation level
 * below SERIALIZABLE, because both transactions can read the same value before
 * either writes.
 *
 * ── The fix ─────────────────────────────────────────────────────────────────
 * A single atomic conditional UPDATE:
 *
 *   UPDATE inventory
 *      SET reserved = reserved + :qty
 *    WHERE variant_id = :v AND warehouse_id = :w
 *      AND on_hand - reserved - safety_stock >= :qty
 *
 * Under READ COMMITTED, when two transactions target the same row the second
 * blocks on the first's row lock, and on release Postgres RE-EVALUATES the
 * WHERE clause against the newly committed row. The loser matches zero rows
 * and we return INSUFFICIENT_STOCK. No application-level lock, no retry loop,
 * no lost update.
 *
 * `rowCount === 0` is therefore the authoritative out-of-stock signal. The
 * CHECK constraint `reserved <= on_hand` is the backstop: even a bug in this
 * file cannot oversell, it can only abort the transaction.
 *
 * ── Deadlocks ───────────────────────────────────────────────────────────────
 * A multi-line checkout locks several rows. Two carts holding the same two
 * variants in opposite order would deadlock, so lines are always sorted by
 * (variantId, warehouseId) before locking: a global, consistent lock order
 * makes the cycle impossible.
 *
 * ── Why reserve at checkout, not add-to-cart ────────────────────────────────
 * Holding stock for every browsing cart strands inventory. Reservations are
 * taken when a customer enters checkout, carry a TTL, and are swept back by a
 * background job if the checkout is abandoned.
 */

export type ReservationLine = {
  variantId: string;
  warehouseId: string;
  quantity: number;
};

export type ReservationFailure = {
  reason: 'insufficient_stock' | 'not_stocked';
  variantId: string;
  warehouseId: string;
  requested: number;
  available: number;
};

export type ReservationGroup = {
  reservationGroupId: string;
  expiresAt: Date;
  lines: ReservationLine[];
};

export const DEFAULT_RESERVATION_TTL_MS = 15 * 60 * 1000;

/** Deterministic lock order — the deadlock-avoidance rule. */
function canonicalOrder(lines: ReservationLine[]): ReservationLine[] {
  return [...lines].sort(
    (a, b) =>
      a.variantId.localeCompare(b.variantId) || a.warehouseId.localeCompare(b.warehouseId)
  );
}

function assertLines(lines: ReservationLine[]) {
  if (lines.length === 0) throw AppError.validation('Reservation requires at least one line');
  for (const l of lines) {
    if (!Number.isInteger(l.quantity) || l.quantity <= 0) {
      throw AppError.validation(`Reservation quantity must be a positive integer`);
    }
  }
}

/**
 * Reserves stock for every line, or nothing at all.
 *
 * Atomicity across lines comes from the enclosing transaction: a failure on
 * line 3 rolls back the holds taken for lines 1 and 2.
 */
export async function reserveStock(
  input: {
    lines: ReservationLine[];
    cartId?: string;
    orderId?: string;
    userId?: string;
    ttlMs?: number;
  },
  tx?: Tx
): Promise<Result<ReservationGroup, AppError>> {
  assertLines(input.lines);

  const run = async (exec: Tx): Promise<Result<ReservationGroup, AppError>> => {
    const db = exec as unknown as ReturnType<typeof getDb>;
    const reservationGroupId = uuidv7();
    const expiresAt = new Date(Date.now() + (input.ttlMs ?? DEFAULT_RESERVATION_TTL_MS));
    const ordered = canonicalOrder(input.lines);
    const failures: ReservationFailure[] = [];

    for (const line of ordered) {
      const updated = await db
        .update(inventory)
        .set({
          reserved: sql`${inventory.reserved} + ${line.quantity}`,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(inventory.variantId, line.variantId),
            eq(inventory.warehouseId, line.warehouseId),
            // The guard that makes this safe under concurrency.
            sql`${inventory.onHand} - ${inventory.reserved} - ${inventory.safetyStock} >= ${line.quantity}`
          )
        )
        .returning({ id: inventory.id, onHand: inventory.onHand, reserved: inventory.reserved });

      if (updated.length === 0) {
        // Distinguish "sold out" from "we never stocked this here" for the UI.
        const [current] = await db
          .select({
            onHand: inventory.onHand,
            reserved: inventory.reserved,
            safetyStock: inventory.safetyStock,
          })
          .from(inventory)
          .where(
            and(
              eq(inventory.variantId, line.variantId),
              eq(inventory.warehouseId, line.warehouseId)
            )
          )
          .limit(1);

        failures.push({
          reason: current ? 'insufficient_stock' : 'not_stocked',
          variantId: line.variantId,
          warehouseId: line.warehouseId,
          requested: line.quantity,
          available: current ? Math.max(0, current.onHand - current.reserved - current.safetyStock) : 0,
        });
        break; // No point locking further rows; the transaction will roll back.
      }

      await db.insert(inventoryReservations).values({
        variantId: line.variantId,
        warehouseId: line.warehouseId,
        quantity: line.quantity,
        reservationGroupId,
        cartId: input.cartId ?? null,
        orderId: input.orderId ?? null,
        userId: input.userId ?? null,
        expiresAt,
        status: 'held',
      });

      await db.insert(inventoryMovements).values({
        variantId: line.variantId,
        warehouseId: line.warehouseId,
        onHandDelta: 0,
        reservedDelta: line.quantity,
        reason: 'reservation_hold',
        referenceType: 'reservation_group',
        referenceId: reservationGroupId,
        actorUserId: input.userId ?? null,
      });
    }

    if (failures.length > 0) {
      // Surface the shortfall to the caller, then undo every hold in this tx.
      throw new ReservationRollback(failures);
    }

    log().info('inventory.reserved', {
      reservationGroupId,
      lineCount: ordered.length,
      expiresAt: expiresAt.toISOString(),
    });

    return ok({ reservationGroupId, expiresAt, lines: ordered });
  };

  try {
    return tx
      ? await run(tx)
      : await withTransaction((t) => run(t), { name: 'inventory.reserve' });
  } catch (e) {
    if (e instanceof ReservationRollback) {
      return err(AppError.insufficientStock({ failures: e.failures }));
    }
    throw e;
  }
}

/** Internal signal used to roll the transaction back while keeping detail. */
class ReservationRollback extends Error {
  constructor(readonly failures: ReservationFailure[]) {
    super('Reservation failed');
    this.name = 'ReservationRollback';
  }
}

/**
 * Converts holds into a permanent stock decrement at payment capture.
 * `on_hand` drops and `reserved` drops by the same amount, so availability is
 * unchanged — the units simply stop being ours.
 */
export async function commitReservations(
  reservationGroupId: string,
  orderId: string,
  tx?: Tx
): Promise<number> {
  const run = async (exec: Tx) => {
    const db = exec as unknown as ReturnType<typeof getDb>;

    const held = await db
      .select()
      .from(inventoryReservations)
      .where(
        and(
          eq(inventoryReservations.reservationGroupId, reservationGroupId),
          eq(inventoryReservations.status, 'held')
        )
      )
      .for('update');

    if (held.length === 0) {
      throw AppError.conflict('No active reservations to commit for this group.', {
        reservationGroupId,
      });
    }

    for (const r of held) {
      const updated = await db
        .update(inventory)
        .set({
          onHand: sql`${inventory.onHand} - ${r.quantity}`,
          reserved: sql`${inventory.reserved} - ${r.quantity}`,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(inventory.variantId, r.variantId),
            eq(inventory.warehouseId, r.warehouseId),
            sql`${inventory.reserved} >= ${r.quantity}`,
            sql`${inventory.onHand} >= ${r.quantity}`
          )
        )
        .returning({ id: inventory.id });

      if (updated.length === 0) {
        // Balances no longer support the commit — abort rather than go negative.
        throw AppError.conflict('Inventory balance changed before commit.', {
          variantId: r.variantId,
        });
      }

      await db.insert(inventoryMovements).values({
        variantId: r.variantId,
        warehouseId: r.warehouseId,
        onHandDelta: -r.quantity,
        reservedDelta: -r.quantity,
        reason: 'order_commit',
        referenceType: 'order',
        referenceId: orderId,
      });
    }

    await db
      .update(inventoryReservations)
      .set({ status: 'committed', committedAt: new Date(), orderId })
      .where(
        and(
          eq(inventoryReservations.reservationGroupId, reservationGroupId),
          eq(inventoryReservations.status, 'held')
        )
      );

    return held.length;
  };

  return tx ? run(tx) : withTransaction((t) => run(t), { name: 'inventory.commit' });
}

/** Returns held stock to the pool — cancellation or abandoned checkout. */
export async function releaseReservations(
  reservationGroupId: string,
  reason: 'reservation_release' | 'reservation_expiry' = 'reservation_release',
  tx?: Tx
): Promise<number> {
  const run = async (exec: Tx) => {
    const db = exec as unknown as ReturnType<typeof getDb>;

    const held = await db
      .select()
      .from(inventoryReservations)
      .where(
        and(
          eq(inventoryReservations.reservationGroupId, reservationGroupId),
          eq(inventoryReservations.status, 'held')
        )
      )
      .for('update');

    for (const r of held) {
      await db
        .update(inventory)
        .set({
          // GREATEST guards against double-release driving reserved negative.
          reserved: sql`GREATEST(${inventory.reserved} - ${r.quantity}, 0)`,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(inventory.variantId, r.variantId),
            eq(inventory.warehouseId, r.warehouseId)
          )
        );

      await db.insert(inventoryMovements).values({
        variantId: r.variantId,
        warehouseId: r.warehouseId,
        onHandDelta: 0,
        reservedDelta: -r.quantity,
        reason,
        referenceType: 'reservation_group',
        referenceId: reservationGroupId,
      });
    }

    await db
      .update(inventoryReservations)
      .set({
        status: reason === 'reservation_expiry' ? 'expired' : 'released',
        releasedAt: new Date(),
      })
      .where(
        and(
          eq(inventoryReservations.reservationGroupId, reservationGroupId),
          eq(inventoryReservations.status, 'held')
        )
      );

    return held.length;
  };

  return tx ? run(tx) : withTransaction((t) => run(t), { name: 'inventory.release' });
}

/**
 * Sweeps expired holds. Claims rows with FOR UPDATE SKIP LOCKED so several
 * workers can run concurrently without contending or double-releasing.
 */
export async function expireStaleReservations(batchSize = 200): Promise<number> {
  return withTransaction(
    async (tx) => {
      const db = tx as unknown as ReturnType<typeof getDb>;

      const due = await db
        .select({ groupId: inventoryReservations.reservationGroupId })
        .from(inventoryReservations)
        .where(
          and(
            eq(inventoryReservations.status, 'held'),
            lte(inventoryReservations.expiresAt, new Date())
          )
        )
        .limit(batchSize)
        .for('update', { skipLocked: true });

      const groups = [...new Set(due.map((d) => d.groupId))];
      let released = 0;
      for (const g of groups) {
        released += await releaseReservations(g, 'reservation_expiry', tx);
      }
      if (released > 0) log().info('inventory.reservations_expired', { groups: groups.length, released });
      return released;
    },
    { name: 'inventory.expire' }
  );
}

/** Read-only availability for display. Never used to authorise a purchase. */
export async function getAvailability(
  variantIds: string[],
  exec: Executor = getDb()
): Promise<Map<string, number>> {
  if (variantIds.length === 0) return new Map();
  const db = exec as ReturnType<typeof getDb>;

  const rows = await db
    .select({
      variantId: inventory.variantId,
      available: sql<number>`SUM(GREATEST(${inventory.onHand} - ${inventory.reserved} - ${inventory.safetyStock}, 0))::int`,
    })
    .from(inventory)
    .where(inArray(inventory.variantId, variantIds))
    .groupBy(inventory.variantId);

  return new Map(rows.map((r) => [r.variantId, Number(r.available)]));
}
