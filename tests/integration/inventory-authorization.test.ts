import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import {
  createInventoryFixture,
  ensureRoles,
  readBalance,
  readMovements,
  resetDatabase,
  signedInAs,
  teardown,
} from '../helpers/db';
import { ROLES } from '@/core/security/rbac';
import { receiveStock } from '@/modules/inventory/stock-service';

beforeAll(ensureRoles);
beforeEach(resetDatabase);
afterAll(teardown);

/**
 * Authorisation at the HTTP boundary.
 *
 * These invoke the exported route handlers, so the whole `route()` wrapper
 * runs: session resolution, RBAC, rate limiting, Zod and idempotency. The
 * division under test is deliberate — a catalog manager may SEE stock but
 * must not MOVE it, and that distinction only exists in the RBAC table.
 */

const BASE = 'http://localhost:3000';

function request(
  path: string,
  init: { method?: string; cookie?: string; body?: unknown; idempotencyKey?: string } = {}
): NextRequest {
  const headers = new Headers({ 'content-type': 'application/json' });
  if (init.cookie) headers.set('cookie', init.cookie);
  if (init.idempotencyKey) headers.set('idempotency-key', init.idempotencyKey);
  return new NextRequest(`${BASE}${path}`, {
    method: init.method ?? 'GET',
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
}

const noParams = { params: Promise.resolve({}) };

let keySeq = 0;
const nextKey = () => `inv-test-key-${(keySeq += 1).toString().padStart(6, '0')}`;

/* ------------------------------------------------------------------ *
 *  Anonymous
 * ------------------------------------------------------------------ */

describe('anonymous callers', () => {
  it('cannot read inventory', async () => {
    const { GET } = await import('@/app/api/v1/admin/inventory/route');
    expect((await GET(request('/api/v1/admin/inventory'), noParams)).status).toBe(401);
  });

  it('cannot read the movement ledger', async () => {
    const { GET } = await import('@/app/api/v1/admin/inventory/movements/route');
    expect((await GET(request('/api/v1/admin/inventory/movements'), noParams)).status).toBe(401);
  });

  it('cannot receive stock', async () => {
    const f = await createInventoryFixture();
    const { POST } = await import('@/app/api/v1/admin/inventory/receipts/route');

    const res = await POST(
      request('/api/v1/admin/inventory/receipts', {
        method: 'POST',
        body: { variantId: f.variantId, quantity: 10 },
        idempotencyKey: nextKey(),
      }),
      noParams
    );

    expect(res.status).toBe(401);
    expect(await readBalance(f.variantId, f.warehouseId)).toBeNull();
  });
});

/* ------------------------------------------------------------------ *
 *  Customer
 * ------------------------------------------------------------------ */

describe('a signed-in customer', () => {
  it('cannot read inventory', async () => {
    const { cookie } = await signedInAs(ROLES.CUSTOMER);
    const { GET } = await import('@/app/api/v1/admin/inventory/route');
    expect((await GET(request('/api/v1/admin/inventory', { cookie }), noParams)).status).toBe(403);
  });

  it('cannot change stock, and nothing moves when they try', async () => {
    const { cookie } = await signedInAs(ROLES.CUSTOMER);
    const f = await createInventoryFixture();
    const { POST } = await import('@/app/api/v1/admin/inventory/receipts/route');

    const res = await POST(
      request('/api/v1/admin/inventory/receipts', {
        method: 'POST',
        cookie,
        body: { variantId: f.variantId, quantity: 10 },
        idempotencyKey: nextKey(),
      }),
      noParams
    );

    expect(res.status).toBe(403);
    expect(await readBalance(f.variantId, f.warehouseId)).toBeNull();
    expect(await readMovements(f.variantId)).toHaveLength(0);
  });

  it('cannot write off stock', async () => {
    const { cookie } = await signedInAs(ROLES.CUSTOMER);
    const f = await createInventoryFixture();
    const { POST } = await import('@/app/api/v1/admin/inventory/damages/route');

    const res = await POST(
      request('/api/v1/admin/inventory/damages', {
        method: 'POST',
        cookie,
        body: { variantId: f.variantId, quantity: 1, note: 'Trying it on.' },
        idempotencyKey: nextKey(),
      }),
      noParams
    );
    expect(res.status).toBe(403);
  });
});

/* ------------------------------------------------------------------ *
 *  Catalog manager — read yes, write no
 * ------------------------------------------------------------------ */

describe('a catalog manager', () => {
  it('may read inventory (INVENTORY_READ is granted)', async () => {
    const { cookie } = await signedInAs(ROLES.CATALOG_MANAGER);
    const { GET } = await import('@/app/api/v1/admin/inventory/route');
    expect((await GET(request('/api/v1/admin/inventory', { cookie }), noParams)).status).toBe(200);
  });

  it('may read the movement ledger', async () => {
    const { cookie } = await signedInAs(ROLES.CATALOG_MANAGER);
    const { GET } = await import('@/app/api/v1/admin/inventory/movements/route');
    expect(
      (await GET(request('/api/v1/admin/inventory/movements', { cookie }), noParams)).status
    ).toBe(200);
  });

  it('may NOT receive stock (INVENTORY_WRITE is not granted)', async () => {
    const { cookie } = await signedInAs(ROLES.CATALOG_MANAGER);
    const f = await createInventoryFixture();
    const { POST } = await import('@/app/api/v1/admin/inventory/receipts/route');

    const res = await POST(
      request('/api/v1/admin/inventory/receipts', {
        method: 'POST',
        cookie,
        body: { variantId: f.variantId, quantity: 10 },
        idempotencyKey: nextKey(),
      }),
      noParams
    );

    expect(res.status).toBe(403);
    expect(await readBalance(f.variantId, f.warehouseId)).toBeNull();
  });

  it('may NOT adjust or write off stock', async () => {
    const { cookie } = await signedInAs(ROLES.CATALOG_MANAGER);
    const f = await createInventoryFixture();

    const { POST: adjust } = await import('@/app/api/v1/admin/inventory/adjustments/route');
    const { POST: damage } = await import('@/app/api/v1/admin/inventory/damages/route');

    const a = await adjust(
      request('/api/v1/admin/inventory/adjustments', {
        method: 'POST',
        cookie,
        body: { variantId: f.variantId, delta: 1, reason: 'other', note: 'Attempting.' },
        idempotencyKey: nextKey(),
      }),
      noParams
    );
    const d = await damage(
      request('/api/v1/admin/inventory/damages', {
        method: 'POST',
        cookie,
        body: { variantId: f.variantId, quantity: 1, note: 'Attempting.' },
        idempotencyKey: nextKey(),
      }),
      noParams
    );

    expect(a.status).toBe(403);
    expect(d.status).toBe(403);
  });
});

/* ------------------------------------------------------------------ *
 *  Admin
 * ------------------------------------------------------------------ */

describe('an administrator', () => {
  it('may receive stock', async () => {
    const { cookie } = await signedInAs(ROLES.ADMIN);
    const f = await createInventoryFixture();
    const { POST } = await import('@/app/api/v1/admin/inventory/receipts/route');

    const res = await POST(
      request('/api/v1/admin/inventory/receipts', {
        method: 'POST',
        cookie,
        body: { variantId: f.variantId, quantity: 10, reference: 'DN-1' },
        idempotencyKey: nextKey(),
      }),
      noParams
    );

    expect(res.status).toBe(201);
    const payload = await res.json();
    expect(payload.data.onHand).toBe(10);
  });

  it('records the acting administrator on the movement', async () => {
    const { cookie, userId } = await signedInAs(ROLES.ADMIN);
    const f = await createInventoryFixture();
    const { POST } = await import('@/app/api/v1/admin/inventory/receipts/route');

    await POST(
      request('/api/v1/admin/inventory/receipts', {
        method: 'POST',
        cookie,
        body: { variantId: f.variantId, quantity: 10 },
        idempotencyKey: nextKey(),
      }),
      noParams
    );

    const [movement] = await readMovements(f.variantId);
    expect(movement.actorUserId).toBe(userId);
  });
});

/* ------------------------------------------------------------------ *
 *  Idempotency
 * ------------------------------------------------------------------ */

describe('idempotency of stock changes', () => {
  it('a replayed receipt does not add stock twice', async () => {
    const { cookie } = await signedInAs(ROLES.ADMIN);
    const f = await createInventoryFixture();
    const { POST } = await import('@/app/api/v1/admin/inventory/receipts/route');
    const key = nextKey();

    const body = { variantId: f.variantId, quantity: 10 };
    const first = await POST(
      request('/api/v1/admin/inventory/receipts', { method: 'POST', cookie, body, idempotencyKey: key }),
      noParams
    );
    const second = await POST(
      request('/api/v1/admin/inventory/receipts', { method: 'POST', cookie, body, idempotencyKey: key }),
      noParams
    );

    expect(first.status).toBe(201);
    expect(second.headers.get('idempotent-replay')).toBe('true');

    expect((await readBalance(f.variantId, f.warehouseId))!.onHand).toBe(10);
    expect(await readMovements(f.variantId)).toHaveLength(1);
  });

  it('a different key is a genuinely separate receipt', async () => {
    const { cookie } = await signedInAs(ROLES.ADMIN);
    const f = await createInventoryFixture();
    const { POST } = await import('@/app/api/v1/admin/inventory/receipts/route');
    const body = { variantId: f.variantId, quantity: 10 };

    await POST(
      request('/api/v1/admin/inventory/receipts', {
        method: 'POST', cookie, body, idempotencyKey: nextKey(),
      }),
      noParams
    );
    await POST(
      request('/api/v1/admin/inventory/receipts', {
        method: 'POST', cookie, body, idempotencyKey: nextKey(),
      }),
      noParams
    );

    expect((await readBalance(f.variantId, f.warehouseId))!.onHand).toBe(20);
  });

  it('requires an idempotency key for a stock change', async () => {
    const { cookie } = await signedInAs(ROLES.ADMIN);
    const f = await createInventoryFixture();
    const { POST } = await import('@/app/api/v1/admin/inventory/receipts/route');

    const res = await POST(
      request('/api/v1/admin/inventory/receipts', {
        method: 'POST',
        cookie,
        body: { variantId: f.variantId, quantity: 10 },
      }),
      noParams
    );
    expect(res.status).toBe(422);
  });

  it('a replayed write-off does not remove stock twice', async () => {
    const { cookie } = await signedInAs(ROLES.ADMIN);
    const f = await createInventoryFixture();
    await receiveStock({ variantId: f.variantId, quantity: 10 }, null);

    const { POST } = await import('@/app/api/v1/admin/inventory/damages/route');
    const key = nextKey();
    const body = { variantId: f.variantId, quantity: 3, note: 'Damaged in transit.' };

    await POST(
      request('/api/v1/admin/inventory/damages', { method: 'POST', cookie, body, idempotencyKey: key }),
      noParams
    );
    await POST(
      request('/api/v1/admin/inventory/damages', { method: 'POST', cookie, body, idempotencyKey: key }),
      noParams
    );

    expect((await readBalance(f.variantId, f.warehouseId))!.onHand).toBe(7);
  });
});

/* ------------------------------------------------------------------ *
 *  Validation at the boundary
 * ------------------------------------------------------------------ */

describe('input validation', () => {
  async function post(path: string, body: unknown) {
    const { cookie } = await signedInAs(ROLES.ADMIN);
    const mod = await import(`@/app/api/v1/admin/inventory/${path}/route`);
    return (mod.POST as (r: NextRequest, c: typeof noParams) => Promise<Response>)(
      request(`/api/v1/admin/inventory/${path}`, {
        method: 'POST',
        cookie,
        body,
        idempotencyKey: nextKey(),
      }),
      noParams
    );
  }

  it('rejects a zero or negative receipt quantity', async () => {
    const f = await createInventoryFixture();
    expect((await post('receipts', { variantId: f.variantId, quantity: 0 })).status).toBe(422);
    expect((await post('receipts', { variantId: f.variantId, quantity: -5 })).status).toBe(422);
  });

  it('rejects a fractional quantity', async () => {
    const f = await createInventoryFixture();
    expect((await post('receipts', { variantId: f.variantId, quantity: 1.5 })).status).toBe(422);
  });

  it('rejects an adjustment with no note', async () => {
    const f = await createInventoryFixture();
    const res = await post('adjustments', {
      variantId: f.variantId,
      delta: 1,
      reason: 'stock_count',
    });
    expect(res.status).toBe(422);
  });

  it('rejects an adjustment with no reason', async () => {
    const f = await createInventoryFixture();
    const res = await post('adjustments', {
      variantId: f.variantId,
      delta: 1,
      note: 'A note that is long enough.',
    });
    expect(res.status).toBe(422);
  });

  it('rejects an adjustment of zero', async () => {
    const f = await createInventoryFixture();
    const res = await post('adjustments', {
      variantId: f.variantId,
      delta: 0,
      reason: 'other',
      note: 'Nothing actually changed.',
    });
    expect(res.status).toBe(422);
  });

  it('rejects a write-off with no explanation', async () => {
    const f = await createInventoryFixture();
    expect((await post('damages', { variantId: f.variantId, quantity: 1 })).status).toBe(422);
    expect((await post('damages', { variantId: f.variantId, quantity: 1, note: 'bad' })).status).toBe(
      422
    );
  });

  it('rejects a malformed variant id', async () => {
    expect((await post('receipts', { variantId: 'not-a-uuid', quantity: 1 })).status).toBe(422);
  });
});
