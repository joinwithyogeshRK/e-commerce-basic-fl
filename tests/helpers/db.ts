import { sql } from 'drizzle-orm';
import { getDb, closeDb } from '@/core/db/client';
import { randomBytes } from 'node:crypto';
import { minor } from '@/core/money';
import {
  inventory,
  productVariants,
  products,
  sellers,
  users,
  warehouses,
} from '@/core/db/schema';

/**
 * Integration-test fixtures.
 *
 * These talk to a real Postgres. Concurrency behaviour (row locks, predicate
 * re-evaluation, SKIP LOCKED, CHECK constraints) cannot be reproduced by a
 * mock, and those are exactly the behaviours under test — so the suite would
 * be worthless without a real database.
 */

export const db = () => getDb();

/** Order matters: children before parents. */
const TABLES = [
  'inventory_movements',
  'inventory_reservations',
  'inventory',
  'order_status_history',
  'order_items',
  'orders',
  'cart_items',
  'carts',
  'wishlist_items',
  'wishlists',
  'product_attribute_values',
  'product_images',
  'product_categories',
  'product_variants',
  'products',
  'warehouses',
  'sellers',
  'idempotency_records',
  'rate_limit_counters',
  'background_jobs',
  'audit_logs',
  'sessions',
  'sms_delivery_reports',
  'auth_events',
  'otp_challenges',
  'phone_identities',
  'user_roles',
  'user_profiles',
  'users',
];

/** Roles must exist for account provisioning to grant `customer`. */
export async function ensureRoles() {
  const d = db();
  const { roles } = await import('@/core/db/schema');
  const { ROLES } = await import('@/core/security/rbac');
  await d
    .insert(roles)
    .values(
      Object.values(ROLES).map((key) => ({ key, name: key, isSystem: true }))
    )
    .onConflictDoNothing({ target: roles.key });
}

export async function resetDatabase() {
  await db().execute(sql.raw(`TRUNCATE TABLE ${TABLES.join(', ')} RESTART IDENTITY CASCADE`));
}

export async function teardown() {
  await closeDb();
}

export type Fixture = {
  userId: string;
  sellerId: string;
  warehouseId: string;
  productId: string;
  variantId: string;
};

export async function createStockFixture(onHand: number, opts: { safetyStock?: number } = {}): Promise<Fixture> {
  const d = db();
  // Random, not uuidv7-derived: a v7 prefix is the TIMESTAMP, so fixtures
  // created in the same millisecond window would collide on unique columns.
  const suffix = randomBytes(5).toString('hex');

  const [user] = await d
    .insert(users)
    .values({ email: `fixture-${suffix}@test.local`, status: 'active' })
    .returning({ id: users.id });

  const [seller] = await d
    .insert(sellers)
    .values({
      ownerUserId: user.id,
      slug: `seller-${suffix}`,
      displayName: `Seller ${suffix}`,
      status: 'active',
    })
    .returning({ id: sellers.id });

  const [warehouse] = await d
    .insert(warehouses)
    .values({ code: `WH-${suffix}`, name: `Warehouse ${suffix}` })
    .returning({ id: warehouses.id });

  const [product] = await d
    .insert(products)
    .values({
      sellerId: seller.id,
      slug: `product-${suffix}`,
      title: `Product ${suffix}`,
      status: 'active',
    })
    .returning({ id: products.id });

  const [variant] = await d
    .insert(productVariants)
    .values({
      productId: product.id,
      sellerId: seller.id,
      sku: `SKU-${suffix}`,
      price: minor(199900),
    })
    .returning({ id: productVariants.id });

  await d.insert(inventory).values({
    variantId: variant.id,
    warehouseId: warehouse.id,
    onHand,
    reserved: 0,
    safetyStock: opts.safetyStock ?? 0,
  });

  return {
    userId: user.id,
    sellerId: seller.id,
    warehouseId: warehouse.id,
    productId: product.id,
    variantId: variant.id,
  };
}

export async function readInventory(variantId: string, warehouseId: string) {
  const [row] = await db()
    .select()
    .from(inventory)
    .where(sql`${inventory.variantId} = ${variantId} AND ${inventory.warehouseId} = ${warehouseId}`)
    .limit(1);
  return row;
}
