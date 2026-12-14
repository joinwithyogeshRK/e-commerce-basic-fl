import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import {
  configuredCheckout,
  createCheckoutFixture,
  db,
  ensureRoles,
  readInventory,
  resetDatabase,
  signedInAs,
  teardown,
} from '../helpers/db';
import {
  createAddress,
  deleteAddress,
  getAddress,
  listAddresses,
  setDefaultAddress,
  updateAddress,
} from '@/modules/identity/address-service';
import { createAddressSchema } from '@/modules/identity/address-validation';
import { checkout } from '@/modules/orders/checkout-service';
import { advanceOrderStatus, assertAdminTransition } from '@/modules/orders/order-service';
import { getOrderDetail, listCustomerOrders } from '@/modules/orders/repository';
import { ROLES } from '@/core/security/rbac';
import { addresses, users } from '@/modules/identity/schema';
import { auditLogs } from '@/modules/platform/schema';
import { orders } from '@/modules/orders/schema';

beforeAll(ensureRoles);
beforeEach(resetDatabase);
afterAll(teardown);

const VALID = {
  type: 'shipping' as const,
  fullName: 'Asha Menon',
  phone: '9876543210',
  line1: '12 Oak Building',
  line2: 'Linking Road',
  landmark: 'Opposite the post office',
  city: 'Mumbai',
  state: 'Maharashtra' as const,
  postalCode: '400050',
  countryCode: 'IN' as const,
  isDefault: false,
};

async function makeUser() {
  const [user] = await db()
    .insert(users)
    .values({ email: `addr-${randomUUID()}@test.local`, status: 'active' })
    .returning({ id: users.id });
  return user.id;
}

const parsed = (over: Record<string, unknown> = {}) =>
  createAddressSchema.parse({ ...VALID, ...over });

/* ------------------------------------------------------------------ *
 *  Address validation
 * ------------------------------------------------------------------ */

describe('Indian address validation', () => {
  it('accepts a well-formed address', () => {
    expect(() => parsed()).not.toThrow();
  });

  it('rejects a PIN code that is not six digits', () => {
    for (const postalCode of ['40005', '4000501', 'ABC123', '']) {
      expect(() => parsed({ postalCode })).toThrow();
    }
  });

  it('rejects a PIN code starting with zero — no such postal region', () => {
    expect(() => parsed({ postalCode: '012345' })).toThrow();
  });

  it('rejects a mobile number that does not start 6-9', () => {
    for (const phone of ['1234567890', '5876543210', '98765', '']) {
      expect(() => parsed({ phone })).toThrow();
    }
  });

  it('normalises a valid mobile number to E.164', () => {
    expect(parsed({ phone: '9876543210' }).phone).toBe('+919876543210');
    expect(parsed({ phone: '+91 98765 43210' }).phone).toBe('+919876543210');
  });

  it('rejects a state that is not Indian', () => {
    expect(() => parsed({ state: 'California' })).toThrow();
  });

  it('rejects a country other than India', () => {
    expect(() => parsed({ countryCode: 'US' })).toThrow();
  });
});

/* ------------------------------------------------------------------ *
 *  Address management
 * ------------------------------------------------------------------ */

describe('address management', () => {
  it('creates an address and makes the first one the default', async () => {
    const userId = await makeUser();
    const address = await createAddress(userId, parsed());

    expect(address.city).toBe('Mumbai');
    expect(address.landmark).toBe('Opposite the post office');
    // The first address is the default: a customer with one address and no
    // default makes checkout ask a pointless question.
    expect(address.isDefault).toBe(true);
  });

  it('keeps exactly one default when another is promoted', async () => {
    const userId = await makeUser();
    const first = await createAddress(userId, parsed());
    const second = await createAddress(userId, parsed({ city: 'Pune', postalCode: '411001' }));

    await setDefaultAddress(userId, second.id);

    const list = await listAddresses(userId);
    expect(list.filter((a) => a.isDefault)).toHaveLength(1);
    expect(list.find((a) => a.isDefault)!.id).toBe(second.id);
    void first;
  });

  it('updates an address', async () => {
    const userId = await makeUser();
    const address = await createAddress(userId, parsed());

    const updated = await updateAddress(userId, address.id, {
      city: 'Pune',
      postalCode: '411001',
    });

    expect(updated.city).toBe('Pune');
    expect(updated.fullName).toBe('Asha Menon');
  });

  it('deletes an address and promotes the next as default', async () => {
    const userId = await makeUser();
    const first = await createAddress(userId, parsed());
    const second = await createAddress(userId, parsed({ city: 'Pune', postalCode: '411001' }));

    expect((await deleteAddress(userId, first.id)).deleted).toBe(true);

    const list = await listAddresses(userId);
    expect(list).toHaveLength(1);
    expect(list[0].id).toBe(second.id);
    expect(list[0].isDefault).toBe(true);
  });

  it('writes an audit entry for every change', async () => {
    const userId = await makeUser();
    const address = await createAddress(userId, parsed());
    await updateAddress(userId, address.id, { city: 'Pune' });
    await deleteAddress(userId, address.id);

    const actions = (
      await db().select().from(auditLogs).where(eq(auditLogs.resourceId, address.id))
    ).map((l) => l.action);

    expect(actions).toEqual(
      expect.arrayContaining([
        'identity.address.created',
        'identity.address.updated',
        'identity.address.deleted',
      ])
    );
  });
});

/* ------------------------------------------------------------------ *
 *  Address ownership
 * ------------------------------------------------------------------ */

describe('address ownership', () => {
  it('does not return another customer address', async () => {
    const a = await makeUser();
    const b = await makeUser();
    const address = await createAddress(a, parsed());

    expect(await getAddress(b, address.id)).toBeNull();
    expect(await listAddresses(b)).toHaveLength(0);
  });

  it('does not let another customer update one', async () => {
    const a = await makeUser();
    const b = await makeUser();
    const address = await createAddress(a, parsed());

    await expect(updateAddress(b, address.id, { city: 'Hacked' })).rejects.toThrow(
      /not found|address/i
    );

    const [row] = await db().select().from(addresses).where(eq(addresses.id, address.id));
    expect(row.city).toBe('Mumbai');
  });

  it('does not let another customer delete one', async () => {
    const a = await makeUser();
    const b = await makeUser();
    const address = await createAddress(a, parsed());

    expect((await deleteAddress(b, address.id)).deleted).toBe(false);
    expect(await listAddresses(a)).toHaveLength(1);
  });

  it('does not let another customer make one their default', async () => {
    const a = await makeUser();
    const b = await makeUser();
    const address = await createAddress(a, parsed());

    await expect(setDefaultAddress(b, address.id)).rejects.toThrow(/not found|address/i);
  });
});

/* ------------------------------------------------------------------ *
 *  Address API ownership
 * ------------------------------------------------------------------ */

describe('address API', () => {
  const BASE = 'http://localhost:3000';
  const noParams = { params: Promise.resolve({}) };
  const withParams = (p: Record<string, string>) => ({ params: Promise.resolve(p) });

  function request(path: string, init: { method?: string; cookie?: string; body?: unknown } = {}) {
    const headers = new Headers({ 'content-type': 'application/json' });
    if (init.cookie) headers.set('cookie', init.cookie);
    return new NextRequest(`${BASE}${path}`, {
      method: init.method ?? 'GET',
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  }

  it('rejects an anonymous caller', async () => {
    const { GET } = await import('@/app/api/v1/account/addresses/route');
    expect((await GET(request('/api/v1/account/addresses'), noParams)).status).toBe(401);
  });

  it('ignores any user id sent in the body', async () => {
    const victim = await signedInAs(ROLES.CUSTOMER);
    const attacker = await signedInAs(ROLES.CUSTOMER);

    const { POST } = await import('@/app/api/v1/account/addresses/route');
    const res = await POST(
      request('/api/v1/account/addresses', {
        method: 'POST',
        cookie: attacker.cookie,
        body: { ...VALID, userId: victim.userId },
      }),
      noParams
    );

    expect(res.status).toBe(201);
    // It landed on the attacker's own account, not the victim's.
    expect(await listAddresses(victim.userId)).toHaveLength(0);
    expect(await listAddresses(attacker.userId)).toHaveLength(1);
  });

  it('returns 404, not 403, for another customer address id', async () => {
    const a = await signedInAs(ROLES.CUSTOMER);
    const b = await signedInAs(ROLES.CUSTOMER);
    const address = await createAddress(a.userId, parsed());

    const { GET } = await import('@/app/api/v1/account/addresses/[addressId]/route');
    const res = await GET(
      request(`/api/v1/account/addresses/${address.id}`, { cookie: b.cookie }),
      withParams({ addressId: address.id })
    );

    // 404 rather than 403: a 403 would confirm the id exists.
    expect(res.status).toBe(404);
  });

  it('rejects an invalid PIN code at the boundary', async () => {
    const { cookie } = await signedInAs(ROLES.CUSTOMER);
    const { POST } = await import('@/app/api/v1/account/addresses/route');

    const res = await POST(
      request('/api/v1/account/addresses', {
        method: 'POST',
        cookie,
        body: { ...VALID, postalCode: '12345' },
      }),
      noParams
    );
    expect(res.status).toBe(422);
  });
});

/* ------------------------------------------------------------------ *
 *  Customer order access
 * ------------------------------------------------------------------ */

describe('customer order access', () => {
  it('lists only the customer own orders', async () => {
    await configuredCheckout(async () => {
      const mine = await createCheckoutFixture({ stock: 5, quantity: 1 });
      const theirs = await createCheckoutFixture({ stock: 5, quantity: 1 });

      await checkout(mine.userId, { addressId: mine.addressId }, randomUUID());
      await checkout(theirs.userId, { addressId: theirs.addressId }, randomUUID());

      const page = await listCustomerOrders(mine.userId);
      expect(page.items).toHaveLength(1);
      expect(page.total).toBe(1);
    });
  });

  it('does not return another customer order by number', async () => {
    await configuredCheckout(async () => {
      const mine = await createCheckoutFixture({ stock: 5, quantity: 1 });
      const theirs = await createCheckoutFixture({ stock: 5, quantity: 1 });
      const { order } = await checkout(
        theirs.userId,
        { addressId: theirs.addressId },
        randomUUID()
      );

      // Even knowing the exact order number, it is simply not found.
      expect(await getOrderDetail(order.orderNumber, mine.userId)).toBeNull();
      expect(await getOrderDetail(order.orderNumber, theirs.userId)).not.toBeNull();
    });
  });

  it('paginates order history', async () => {
    await configuredCheckout(async () => {
      const f = await createCheckoutFixture({ stock: 20, quantity: 1 });
      await checkout(f.userId, { addressId: f.addressId }, randomUUID());

      const page = await listCustomerOrders(f.userId, 1, 10);
      expect(page.pages).toBe(1);
      expect(page.page).toBe(1);
    });
  });

  it('shows payment as pending on a new order', async () => {
    await configuredCheckout(async () => {
      const f = await createCheckoutFixture({ stock: 5, quantity: 1 });
      const { order } = await checkout(f.userId, { addressId: f.addressId }, randomUUID());

      const detail = await getOrderDetail(order.orderNumber, f.userId);
      expect(detail!.paymentStatus).toBe('unpaid');
      expect(detail!.status).toBe('pending');
      expect(detail!.reservationExpiresAt).not.toBeNull();
    });
  });
});

/* ------------------------------------------------------------------ *
 *  Order state machine
 * ------------------------------------------------------------------ */

describe('order state transitions', () => {
  it('permits only the defined fulfilment moves', () => {
    expect(() => assertAdminTransition('confirmed', 'processing')).not.toThrow();
    expect(() => assertAdminTransition('processing', 'shipped')).not.toThrow();
    expect(() => assertAdminTransition('shipped', 'delivered')).not.toThrow();
    expect(() => assertAdminTransition('pending', 'cancelled')).not.toThrow();
  });

  it('refuses to skip fulfilment steps', () => {
    expect(() => assertAdminTransition('pending', 'shipped')).toThrow();
    expect(() => assertAdminTransition('confirmed', 'delivered')).toThrow();
  });

  it('refuses to reopen a terminal order', () => {
    expect(() => assertAdminTransition('delivered', 'processing')).toThrow();
    expect(() => assertAdminTransition('cancelled', 'confirmed')).toThrow();
  });

  it('offers no administrative route to confirmed — payment owns that', async () => {
    const { ADMIN_ORDER_TRANSITIONS } = await import('@/modules/orders/order-service');
    for (const allowed of Object.values(ADMIN_ORDER_TRANSITIONS)) {
      expect(allowed).not.toContain('confirmed');
    }
  });

  it('refuses to ship an order that was never paid', async () => {
    await configuredCheckout(async () => {
      const f = await createCheckoutFixture({ stock: 5, quantity: 1 });
      const { order } = await checkout(f.userId, { addressId: f.addressId }, randomUUID());
      const staff = await signedInAs(ROLES.ADMIN);

      await expect(
        advanceOrderStatus(order.orderId, 'shipped', 'Trying it on.', staff.userId)
      ).rejects.toThrow(/cannot move from pending to shipped/i);

      const [row] = await db().select().from(orders).where(eq(orders.id, order.orderId));
      expect(row.status).toBe('pending');
      expect(row.paymentStatus).toBe('unpaid');
    });
  });

  it('audits a valid transition', async () => {
    await configuredCheckout(async () => {
      const f = await createCheckoutFixture({ stock: 5, quantity: 1 });
      const { order } = await checkout(f.userId, { addressId: f.addressId }, randomUUID());
      const staff = await signedInAs(ROLES.ADMIN);

      const { confirmOrderPayment } = await import('@/modules/orders/order-service');
      await confirmOrderPayment(order.orderId);

      await advanceOrderStatus(order.orderId, 'processing', 'Picking started.', staff.userId);

      const entry = (
        await db().select().from(auditLogs).where(eq(auditLogs.resourceId, order.orderId))
      ).find((l) => l.action === 'orders.order.status_changed');

      expect(entry).toBeDefined();
      expect(entry!.actorUserId).toBe(staff.userId);
    });
  });
});

/* ------------------------------------------------------------------ *
 *  Admin order API
 * ------------------------------------------------------------------ */

describe('admin order API', () => {
  const BASE = 'http://localhost:3000';
  const noParams = { params: Promise.resolve({}) };
  const withParams = (p: Record<string, string>) => ({ params: Promise.resolve(p) });

  function request(path: string, init: { method?: string; cookie?: string; body?: unknown } = {}) {
    const headers = new Headers({ 'content-type': 'application/json' });
    if (init.cookie) headers.set('cookie', init.cookie);
    return new NextRequest(`${BASE}${path}`, {
      method: init.method ?? 'GET',
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  }

  it('rejects anonymous and customer callers', async () => {
    const { GET } = await import('@/app/api/v1/admin/orders/route');
    expect((await GET(request('/api/v1/admin/orders'), noParams)).status).toBe(401);

    const customer = await signedInAs(ROLES.CUSTOMER);
    expect(
      (await GET(request('/api/v1/admin/orders', { cookie: customer.cookie }), noParams)).status
    ).toBe(403);
  });

  it('rejects a catalog manager — they have no order permission', async () => {
    const { cookie } = await signedInAs(ROLES.CATALOG_MANAGER);
    const { GET } = await import('@/app/api/v1/admin/orders/route');
    expect((await GET(request('/api/v1/admin/orders', { cookie }), noParams)).status).toBe(403);
  });

  it('allows support to read and lists every order', async () => {
    await configuredCheckout(async () => {
      const f = await createCheckoutFixture({ stock: 5, quantity: 1 });
      await checkout(f.userId, { addressId: f.addressId }, randomUUID());

      const { cookie } = await signedInAs(ROLES.SUPPORT);
      const { GET } = await import('@/app/api/v1/admin/orders/route');
      const res = await GET(request('/api/v1/admin/orders', { cookie }), noParams);

      expect(res.status).toBe(200);
      const payload = await res.json();
      expect(payload.data.items).toHaveLength(1);
    });
  });

  it('filters by status and searches by order number', async () => {
    await configuredCheckout(async () => {
      const f = await createCheckoutFixture({ stock: 5, quantity: 1 });
      const { order } = await checkout(f.userId, { addressId: f.addressId }, randomUUID());

      const { cookie } = await signedInAs(ROLES.ADMIN);
      const { GET } = await import('@/app/api/v1/admin/orders/route');

      const pending = await (
        await GET(request('/api/v1/admin/orders?status=pending', { cookie }), noParams)
      ).json();
      expect(pending.data.items).toHaveLength(1);

      const shipped = await (
        await GET(request('/api/v1/admin/orders?status=shipped', { cookie }), noParams)
      ).json();
      expect(shipped.data.items).toHaveLength(0);

      const searched = await (
        await GET(
          request(`/api/v1/admin/orders?q=${order.orderNumber}`, { cookie }),
          noParams
        )
      ).json();
      expect(searched.data.items[0].orderNumber).toBe(order.orderNumber);
    });
  });

  it('refuses a support user attempting a status change', async () => {
    await configuredCheckout(async () => {
      const f = await createCheckoutFixture({ stock: 5, quantity: 1 });
      const { order } = await checkout(f.userId, { addressId: f.addressId }, randomUUID());

      const { cookie } = await signedInAs(ROLES.SUPPORT);
      const { POST } = await import('@/app/api/v1/admin/orders/[orderNumber]/status/route');

      const res = await POST(
        request(`/api/v1/admin/orders/${order.orderNumber}/status`, {
          method: 'POST',
          cookie,
          body: { toStatus: 'cancelled', note: 'Trying it on.' },
        }),
        withParams({ orderNumber: order.orderNumber })
      );

      // ORDER_WRITE_ANY is admin-only.
      expect(res.status).toBe(403);
    });
  });

  it('offers no way to set a payment status through the API', async () => {
    await configuredCheckout(async () => {
      const f = await createCheckoutFixture({ stock: 5, quantity: 1 });
      const { order } = await checkout(f.userId, { addressId: f.addressId }, randomUUID());

      const { cookie } = await signedInAs(ROLES.ADMIN);
      const { POST } = await import('@/app/api/v1/admin/orders/[orderNumber]/status/route');

      for (const toStatus of ['confirmed', 'paid', 'delivered']) {
        const res = await POST(
          request(`/api/v1/admin/orders/${order.orderNumber}/status`, {
            method: 'POST',
            cookie,
            body: { toStatus, note: 'Attempting.' },
          }),
          withParams({ orderNumber: order.orderNumber })
        );
        // `confirmed` and `paid` are not in the enum; `delivered` is an
        // invalid transition from pending.
        expect(res.ok).toBe(false);
      }

      const [row] = await db().select().from(orders).where(eq(orders.id, order.orderId));
      expect(row.paymentStatus).toBe('unpaid');
    });
  });

  it('releases held stock when an admin cancels an unpaid order', async () => {
    await configuredCheckout(async () => {
      const f = await createCheckoutFixture({ stock: 5, quantity: 2 });
      const { order } = await checkout(f.userId, { addressId: f.addressId }, randomUUID());

      const { cookie } = await signedInAs(ROLES.ADMIN);
      const { POST } = await import('@/app/api/v1/admin/orders/[orderNumber]/status/route');

      const res = await POST(
        request(`/api/v1/admin/orders/${order.orderNumber}/status`, {
          method: 'POST',
          cookie,
          body: { toStatus: 'cancelled', note: 'Customer called to cancel.' },
        }),
        withParams({ orderNumber: order.orderNumber })
      );

      expect(res.status).toBe(200);
      const inv = await readInventory(f.variantId, f.warehouseId);
      expect(inv.reserved).toBe(0);
      expect(inv.onHand).toBe(5);
    });
  });

  it('requires a note on every status change', async () => {
    await configuredCheckout(async () => {
      const f = await createCheckoutFixture({ stock: 5, quantity: 1 });
      const { order } = await checkout(f.userId, { addressId: f.addressId }, randomUUID());

      const { cookie } = await signedInAs(ROLES.ADMIN);
      const { POST } = await import('@/app/api/v1/admin/orders/[orderNumber]/status/route');

      const res = await POST(
        request(`/api/v1/admin/orders/${order.orderNumber}/status`, {
          method: 'POST',
          cookie,
          body: { toStatus: 'cancelled' },
        }),
        withParams({ orderNumber: order.orderNumber })
      );
      expect(res.status).toBe(422);
    });
  });
});
