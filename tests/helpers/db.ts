import { sql } from 'drizzle-orm';
import { getDb, closeDb } from '@/core/db/client';
import { randomBytes } from 'node:crypto';
import { minor } from '@/core/money';
import {
  inventory,
  productVariants,
  products,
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
  'store_settings',
  'inventory_movements',
  'inventory_reservations',
  'inventory',
  'order_status_history',
  'order_items',
  'payment_attempts',
  // Shipment, return and review rows all hang off an order and were leaking
  // between tests. `coupons` has no parent at all, so a fixed code inserted
  // by one test survived into every later run and collided with the unique
  // index on upper(code) — a test that passed alone and failed in the suite.
  'shipment_events',
  'shipment_dispatches',
  'shipment_items',
  'shipments',
  'return_items',
  'returns',
  'review_images',
  'reviews',
  'coupons',
  'orders',
  'cart_items',
  'carts',
  'wishlist_items',
  'wishlists',
  'collection_products',
  'collections',
  'product_attribute_values',
  'product_attributes',
  'product_images',
  'product_categories',
  'product_variants',
  'products',
  'categories',
  'brands',
  'warehouses',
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

/**
 * Seeds roles, permissions and the grants between them.
 *
 * `resolveSession` reads permissions from `role_permissions`, not from the
 * in-memory `ROLE_PERMISSIONS` map, so seeding roles alone would give every
 * test principal an empty permission set — and every authorisation test
 * would "pass" by denying access for the wrong reason.
 */
export async function ensureRoles() {
  const d = db();
  const { roles, permissions, rolePermissions } = await import('@/core/db/schema');
  const { ROLES, PERMISSIONS, ROLE_PERMISSIONS } = await import('@/core/security/rbac');
  await d
    .insert(roles)
    .values(Object.values(ROLES).map((key) => ({ key, name: key, isSystem: true })))
    .onConflictDoNothing({ target: roles.key });

  await d
    .insert(permissions)
    .values(Object.values(PERMISSIONS).map((key) => ({ key, description: key })))
    .onConflictDoNothing({ target: permissions.key });

  const roleRows = await d.select({ id: roles.id, key: roles.key }).from(roles);
  const permRows = await d.select({ id: permissions.id, key: permissions.key }).from(permissions);
  const roleByKey = new Map(roleRows.map((r) => [r.key, r.id]));
  const permByKey = new Map(permRows.map((p) => [p.key, p.id]));

  for (const [roleKey, perms] of Object.entries(ROLE_PERMISSIONS)) {
    const roleId = roleByKey.get(roleKey);
    if (!roleId) continue;
    const values = perms
      .map((p) => permByKey.get(p))
      .filter((id): id is string => !!id)
      .map((permissionId) => ({ roleId, permissionId }));
    if (values.length) await d.insert(rolePermissions).values(values).onConflictDoNothing();
  }

}

export async function resetDatabase() {
  await db().execute(sql.raw(`TRUNCATE TABLE ${TABLES.join(', ')} RESTART IDENTITY CASCADE`));
}

export async function teardown() {
  await closeDb();
}

export type Fixture = {
  userId: string;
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


  const [warehouse] = await d
    .insert(warehouses)
    .values({ code: `WH-${suffix}`, name: `Warehouse ${suffix}` })
    .returning({ id: warehouses.id });

  const [product] = await d
    .insert(products)
    .values({
      slug: `product-${suffix}`,
      title: `Product ${suffix}`,
      // `products_publishable_fields` requires all three on an active row.
      description: `Fixture product ${suffix}`,
      minPrice: minor(199900),
      maxPrice: minor(199900),
      status: 'active',
      publishedAt: new Date(),
    })
    .returning({ id: products.id });

  const [variant] = await d
    .insert(productVariants)
    .values({
      productId: product.id,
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

/* ------------------------------------------------------------------ *
 *  Catalogue fixtures
 * ------------------------------------------------------------------ */

/**
 * Creates a principal carrying exactly the permissions named.
 *
 * Built by hand rather than by signing in, so a test can assert what a
 * specific permission does without also exercising the whole auth flow.
 */
export async function principalWith(permissions: string[]) {
  const { uuidv7 } = await import('@/core/ids');
  return {
    sessionId: uuidv7(),
    userId: uuidv7(),
    phoneE164: null,
    email: null,
    status: 'active',
    roles: ['test'],
    permissions: new Set(permissions),
  };
}

/** A category, created through the service so `path`/`depth` are real. */
export async function createCategoryFixture(name: string, parentId?: string) {
  const { createCategory } = await import('@/modules/catalog/category-service');
  const suffix = randomBytes(4).toString('hex');
  return createCategory(
    { name, slug: `${name.toLowerCase().replace(/\s+/g, '-')}-${suffix}`, parentId: parentId ?? null,
      position: 0, isActive: true },
    null
  );
}

/** A draft product with one priced variant — the minimum publishable shape. */
export async function createProductFixture(
  overrides: Partial<{
    title: string;
    description: string | null;
    price: string;
    compareAtPrice: string | null;
    categoryIds: string[];
    variants: number;
  }> = {}
) {
  const { createProduct } = await import('@/modules/catalog/product-service');
  const suffix = randomBytes(5).toString('hex');
  const count = overrides.variants ?? 1;

  return createProduct(
    {
      title: overrides.title ?? `Fixture ${suffix}`,
      slug: `fixture-${suffix}`,
      shortDescription: 'A fixture product.',
      description: overrides.description === undefined ? 'A full description.' : overrides.description,
      productType: 'apparel',
      brandId: null,
      // INR, like the store. The fixture used to seed USD products into
      // INR carts, which is the same mismatch that let a flat Rs 99
      // delivery charge be added to a bag of dollars in production.
      currency: 'INR',
      seoTitle: null,
      seoDescription: null,
      categoryIds: overrides.categoryIds ?? [],
      primaryCategoryId: overrides.categoryIds?.[0] ?? null,
      collectionIds: [],
      variants: Array.from({ length: count }, (_, i) => ({
        sku: `SKU-${suffix}-${i}`,
        title: `Variant ${i}`,
        price: overrides.price ?? '100.00',
        compareAtPrice: overrides.compareAtPrice ?? null,
        currency: 'INR' as const,
        options: { size: ['S', 'M', 'L', 'XL'][i % 4], color: 'Ink' },
        weightGrams: null,
        isActive: true,
        position: i,
      })),
    },
    null
  );
}

/**
 * Creates a real user with a real role grant and returns a session cookie.
 *
 * Deliberately goes through `createSession` and the `user_roles` table rather
 * than fabricating a principal: the point of these tests is that the RBAC
 * resolution path works, so short-circuiting it would test nothing.
 */
export async function signedInAs(roleKey: string): Promise<{ cookie: string; userId: string }> {
  const d = db();
  const { users, userRoles, roles } = await import('@/core/db/schema');
  const { createSession } = await import('@/core/security/session');
  const { eq } = await import('drizzle-orm');

  const suffix = randomBytes(5).toString('hex');
  const [user] = await d
    .insert(users)
    .values({ email: `rbac-${suffix}@test.local`, status: 'active' })
    .returning({ id: users.id });

  await d
    .insert(roles)
    .values({ key: roleKey, name: roleKey, isSystem: true })
    .onConflictDoNothing({ target: roles.key });

  const [role] = await d.select().from(roles).where(eq(roles.key, roleKey));
  await d.insert(userRoles).values({ userId: user.id, roleId: role.id }).onConflictDoNothing();

  const { token } = await createSession(user.id);
  return { cookie: `ao_session=${token}`, userId: user.id };
}

/* ------------------------------------------------------------------ *
 *  Inventory fixtures
 * ------------------------------------------------------------------ */

/**
 * Creates exactly one active warehouse.
 *
 * `resolvePrimaryWarehouseId` refuses when more than one exists, which is the
 * intended guard rather than a limitation — so inventory fixtures must create
 * one and only one.
 */
export async function ensurePrimaryWarehouse(code = 'AO-TEST'): Promise<string> {
  const d = db();
  const { warehouses } = await import('@/modules/inventory/schema');
  const [row] = await d
    .insert(warehouses)
    .values({ code, name: 'Primary', city: 'Mumbai' })
    .onConflictDoNothing({ target: warehouses.code })
    .returning({ id: warehouses.id });

  if (row) return row.id;

  const { eq } = await import('drizzle-orm');
  const [existing] = await d
    .select({ id: warehouses.id })
    .from(warehouses)
    .where(eq(warehouses.code, code));
  return existing.id;
}

/** A published product with one variant, plus the primary warehouse. */
export async function createInventoryFixture(options: { variants?: number } = {}) {
  const { createProductFixture } = await import('./db');
  const warehouseId = await ensurePrimaryWarehouse();
  const product = await createProductFixture({ variants: options.variants ?? 1 });

  const d = db();
  const { productVariants } = await import('@/modules/catalog/schema');
  const { eq } = await import('drizzle-orm');
  const variants = await d
    .select({ id: productVariants.id, sku: productVariants.sku })
    .from(productVariants)
    .where(eq(productVariants.productId, product.id));

  // `variantId`/`sku` are conveniences for the common single-variant case.
  // A fixture created with `variants: 0` legitimately has neither.
  return {
    warehouseId,
    product,
    variants,
    variantId: variants[0]?.id ?? '',
    sku: variants[0]?.sku ?? '',
  };
}

/** Reads the raw balance row for assertions. */
export async function readBalance(variantId: string, warehouseId: string) {
  const d = db();
  const { inventory } = await import('@/modules/inventory/schema');
  const { and, eq } = await import('drizzle-orm');
  const [row] = await d
    .select()
    .from(inventory)
    .where(and(eq(inventory.variantId, variantId), eq(inventory.warehouseId, warehouseId)));
  return row ?? null;
}

/** Every ledger movement for a variant, oldest first. */
export async function readMovements(variantId: string) {
  const d = db();
  const { inventoryMovements } = await import('@/modules/inventory/schema');
  const { asc, eq } = await import('drizzle-orm');
  return d
    .select()
    .from(inventoryMovements)
    .where(eq(inventoryMovements.variantId, variantId))
    .orderBy(asc(inventoryMovements.createdAt), asc(inventoryMovements.id));
}

/* ------------------------------------------------------------------ *
 *  Checkout fixtures
 * ------------------------------------------------------------------ */

/**
 * Runs `fn` with shipping and tax policy configured.
 *
 * Checkout refuses to price an order when the business policy is unset, which
 * is the intended production behaviour — so a test that wants to place an
 * order must state a policy, exactly as a deployment would. Restored
 * afterwards so the unconfigured path stays testable.
 */
/**
 * Runs `fn` with checkout policy explicitly ABSENT.
 *
 * The mirror of `configuredCheckout`, and needed for the same reason. Tests
 * that assert the unconfigured behaviour used to rely on the ambient
 * environment simply not having those variables — true until someone set
 * them in `.env.local` to exercise checkout locally, at which point two
 * tests started failing for a reason that had nothing to do with the code
 * they cover. A test that asserts the absence of configuration has to create
 * that absence.
 */
export async function unconfiguredCheckout<T>(fn: () => Promise<T>): Promise<T> {
  const keys = [
    'CHECKOUT_SHIPPING_MODE',
    'CHECKOUT_SHIPPING_FLAT_MINOR',
    'CHECKOUT_TAX_MODE',
    'CHECKOUT_TAX_BPS',
  ] as const;
  const previous = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  for (const k of keys) delete process.env[k];

  try {
    return await fn();
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

export async function configuredCheckout<T>(
  fn: () => Promise<T>,
  policy: { shipping?: string; shippingFlat?: string; tax?: string; taxBps?: string } = {}
): Promise<T> {
  const previous = {
    CHECKOUT_SHIPPING_MODE: process.env.CHECKOUT_SHIPPING_MODE,
    CHECKOUT_SHIPPING_FLAT_MINOR: process.env.CHECKOUT_SHIPPING_FLAT_MINOR,
    CHECKOUT_TAX_MODE: process.env.CHECKOUT_TAX_MODE,
    CHECKOUT_TAX_BPS: process.env.CHECKOUT_TAX_BPS,
  };

  process.env.CHECKOUT_SHIPPING_MODE = policy.shipping ?? 'free';
  if (policy.shippingFlat) process.env.CHECKOUT_SHIPPING_FLAT_MINOR = policy.shippingFlat;
  else delete process.env.CHECKOUT_SHIPPING_FLAT_MINOR;
  process.env.CHECKOUT_TAX_MODE = policy.tax ?? 'none';
  if (policy.taxBps) process.env.CHECKOUT_TAX_BPS = policy.taxBps;
  else delete process.env.CHECKOUT_TAX_BPS;

  try {
    return await fn();
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

/**
 * A customer with a saved address, a stocked published product and an active
 * cart holding it — everything checkout needs and nothing it does not.
 */
export async function createCheckoutFixture(
  options: { stock?: number; quantity?: number; price?: string } = {}
) {
  const d = db();
  const suffix = randomBytes(5).toString('hex');

  const warehouseId = await ensurePrimaryWarehouse();

  const { createProductFixture } = await import('./db');
  const { publishProduct } = await import('@/modules/catalog/product-service');
  const { receiveStock } = await import('@/modules/inventory/stock-service');
  const { productVariants } = await import('@/modules/catalog/schema');
  const { users, addresses } = await import('@/modules/identity/schema');
  const { carts, cartItems } = await import('@/modules/cart/schema');
  const { eq } = await import('drizzle-orm');

  const product = await createProductFixture({ price: options.price ?? '100.00' });
  await publishProduct(product.id, product.version, null);

  const [variant] = await d
    .select({ id: productVariants.id, price: productVariants.price })
    .from(productVariants)
    .where(eq(productVariants.productId, product.id));

  await receiveStock({ variantId: variant.id, quantity: options.stock ?? 10 }, null);

  const [user] = await d
    .insert(users)
    .values({ email: `checkout-${suffix}@test.local`, status: 'active' })
    .returning({ id: users.id });

  const [address] = await d
    .insert(addresses)
    .values({
      userId: user.id,
      fullName: 'Test Buyer',
      phone: '+919876543210',
      line1: '12 Oak Building',
      line2: 'Linking Road',
      city: 'Mumbai',
      state: 'Maharashtra',
      postalCode: '400050',
      countryCode: 'IN',
      isDefault: true,
    })
    .returning({ id: addresses.id });

  const [cart] = await d
    .insert(carts)
    .values({ userId: user.id, status: 'active', currency: 'INR' })
    .returning({ id: carts.id });

  await d.insert(cartItems).values({
    cartId: cart.id,
    variantId: variant.id,
    quantity: options.quantity ?? 1,
    unitPriceSnapshot: variant.price,
    currency: 'INR',
  });

  return {
    userId: user.id,
    addressId: address.id,
    cartId: cart.id,
    productId: product.id,
    variantId: variant.id,
    warehouseId,
    /** Moves the catalogue price so a price-change path can be exercised. */
    async setVariantPrice(price: string) {
      const { fromNumericString } = await import('@/core/money');
      await d
        .update(productVariants)
        .set({ price: fromNumericString(price) })
        .where(eq(productVariants.id, variant.id));
    },
  };
}
