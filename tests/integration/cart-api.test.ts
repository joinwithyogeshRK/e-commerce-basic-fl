import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import {
  createInventoryFixture,
  db,
  ensureRoles,
  readBalance,
  resetDatabase,
  signedInAs,
  teardown,
} from '../helpers/db';
import { receiveStock } from '@/modules/inventory/stock-service';
import { ROLES } from '@/core/security/rbac';
import {
  GUEST_CART_COOKIE,
  generateGuestToken,
  hashGuestToken,
} from '@/modules/cart/identity';
import { addToCart } from '@/modules/cart/cart-service';
import { getCartView } from '@/modules/cart/repository';
import { carts } from '@/modules/cart/schema';

beforeAll(ensureRoles);
beforeEach(resetDatabase);
afterAll(teardown);

/**
 * HTTP-level cart and wishlist behaviour.
 *
 * These exercise the whole `route()` wrapper, which is the only place guest
 * identity is derived. The point under test is that ownership comes from the
 * cookie or the session and from nowhere else — no body field, no header and
 * no id in a response can redirect an operation to someone else's bag.
 */

const BASE = 'http://localhost:3000';
const noParams = { params: Promise.resolve({}) };

function request(
  path: string,
  init: { method?: string; cookie?: string; body?: unknown } = {}
): NextRequest {
  const headers = new Headers({ 'content-type': 'application/json' });
  if (init.cookie) headers.set('cookie', init.cookie);
  return new NextRequest(`${BASE}${path}`, {
    method: init.method ?? 'GET',
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
}

async function stocked(quantity = 10, variants = 1) {
  const f = await createInventoryFixture({ variants });
  const { publishProduct } = await import('@/modules/catalog/product-service');
  await publishProduct(f.product.id, f.product.version, null);
  for (const v of f.variants) await receiveStock({ variantId: v.id, quantity }, null);
  return f;
}

const guestCookie = () => {
  const token = generateGuestToken();
  return { cookie: `${GUEST_CART_COOKIE}=${token}`, tokenHash: hashGuestToken(token) };
};

describe('cart API — guest identity', () => {
  it('returns an empty cart for a caller with no identity at all', async () => {
    const { GET } = await import('@/app/api/v1/cart/route');
    const res = await GET(request('/api/v1/cart'), noParams);
    const payload = await res.json();

    expect(res.status).toBe(200);
    expect(payload.data.lines).toEqual([]);
    expect(payload.data.subtotal).toBe('0.00');
  });

  it('does not mint a guest cookie or a cart on a read', async () => {
    const { GET } = await import('@/app/api/v1/cart/route');
    const res = await GET(request('/api/v1/cart'), noParams);

    // A crawler hitting the endpoint must not acquire an identity.
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(await db().select().from(carts)).toHaveLength(0);
  });

  it('mints a guest cookie on the first write', async () => {
    const f = await stocked();
    const { POST } = await import('@/app/api/v1/cart/items/route');

    const res = await POST(
      request('/api/v1/cart/items', {
        method: 'POST',
        body: { variantId: f.variantId, quantity: 1 },
      }),
      noParams
    );

    const cookie = res.headers.get('set-cookie');
    expect(cookie).toContain(`${GUEST_CART_COOKIE}=`);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Lax');

    // The cookie carries the token; the database stores only its hash.
    const token = /ao_guest_cart=([^;]+)/.exec(cookie ?? '')?.[1] ?? '';
    const [row] = await db().select().from(carts);
    expect(row.anonymousTokenHash).toBe(hashGuestToken(token));
    expect(row.anonymousTokenHash).not.toBe(token);
  });

  it('serves a guest cart addressed by its cookie', async () => {
    const f = await stocked();
    const g = guestCookie();

    await addToCart({ kind: 'guest', tokenHash: g.tokenHash }, {
      variantId: f.variantId,
      quantity: 2,
    });

    const { GET } = await import('@/app/api/v1/cart/route');
    const res = await GET(request('/api/v1/cart', { cookie: g.cookie }), noParams);
    const payload = await res.json();

    expect(payload.data.lines).toHaveLength(1);
    expect(payload.data.lines[0].quantity).toBe(2);
  });

  it('ignores a malformed guest cookie rather than treating it as a lookup', async () => {
    const { GET } = await import('@/app/api/v1/cart/route');
    const res = await GET(
      request('/api/v1/cart', { cookie: `${GUEST_CART_COOKIE}=../../etc/passwd` }),
      noParams
    );
    const payload = await res.json();

    expect(res.status).toBe(200);
    expect(payload.data.lines).toEqual([]);
  });

  it('never returns a cart id or owner token in the response', async () => {
    const f = await stocked();
    const g = guestCookie();
    await addToCart({ kind: 'guest', tokenHash: g.tokenHash }, {
      variantId: f.variantId,
      quantity: 1,
    });

    const { GET } = await import('@/app/api/v1/cart/route');
    const body = await (await GET(request('/api/v1/cart', { cookie: g.cookie }), noParams)).text();

    expect(body).not.toContain(g.tokenHash);
    expect(body).not.toContain('cartId');
    expect(body).not.toContain('anonymousToken');
  });
});

describe('cart API — ownership', () => {
  it('shows a signed-in customer their own cart, not the guest cookie cart', async () => {
    const f = await stocked();
    const { cookie: session } = await signedInAs(ROLES.CUSTOMER);
    const g = guestCookie();

    // Something in the guest cart; nothing in the account's.
    await addToCart({ kind: 'guest', tokenHash: g.tokenHash }, {
      variantId: f.variantId,
      quantity: 3,
    });

    const { GET } = await import('@/app/api/v1/cart/route');
    const res = await GET(
      request('/api/v1/cart', { cookie: `${session}; ${g.cookie}` }),
      noParams
    );
    const payload = await res.json();

    // The session wins. A stale guest cookie must not shadow the account.
    expect(payload.data.lines).toEqual([]);
  });

  it('keeps two signed-in customers isolated', async () => {
    const f = await stocked();
    const a = await signedInAs(ROLES.CUSTOMER);
    const b = await signedInAs(ROLES.CUSTOMER);

    const { POST } = await import('@/app/api/v1/cart/items/route');
    await POST(
      request('/api/v1/cart/items', {
        method: 'POST',
        cookie: a.cookie,
        body: { variantId: f.variantId, quantity: 2 },
      }),
      noParams
    );

    const { GET } = await import('@/app/api/v1/cart/route');
    const bView = await (await GET(request('/api/v1/cart', { cookie: b.cookie }), noParams)).json();
    expect(bView.data.lines).toEqual([]);

    const aView = await (await GET(request('/api/v1/cart', { cookie: a.cookie }), noParams)).json();
    expect(aView.data.lines[0].quantity).toBe(2);
  });

  it('cannot be redirected to another cart by a body field', async () => {
    const f = await stocked();
    const a = await signedInAs(ROLES.CUSTOMER);
    const b = await signedInAs(ROLES.CUSTOMER);

    await addToCart({ kind: 'user', userId: a.userId }, { variantId: f.variantId, quantity: 5 });

    const { PATCH } = await import('@/app/api/v1/cart/items/route');
    const res = await PATCH(
      request('/api/v1/cart/items', {
        method: 'PATCH',
        cookie: b.cookie,
        // Extra fields naming A's identity are ignored by the schema and by
        // the service, which resolves the cart from the session alone.
        body: {
          variantId: f.variantId,
          quantity: 1,
          userId: a.userId,
          cartId: 'whatever',
        },
      }),
      noParams
    );

    expect(res.status).toBe(404);
    const aCart = await getCartView({ kind: 'user', userId: a.userId });
    expect(aCart.lines[0].quantity).toBe(5);
  });
});

describe('cart API — validation', () => {
  it('rejects a non-uuid variant id', async () => {
    const { POST } = await import('@/app/api/v1/cart/items/route');
    const res = await POST(
      request('/api/v1/cart/items', {
        method: 'POST',
        body: { variantId: 'not-a-uuid', quantity: 1 },
      }),
      noParams
    );
    expect(res.status).toBe(422);
  });

  it('rejects zero, negative and fractional quantities', async () => {
    const f = await stocked();
    const { POST } = await import('@/app/api/v1/cart/items/route');

    for (const quantity of [0, -3, 1.5]) {
      const res = await POST(
        request('/api/v1/cart/items', {
          method: 'POST',
          body: { variantId: f.variantId, quantity },
        }),
        noParams
      );
      expect(res.status).toBe(422);
    }
  });

  it('refuses a quantity beyond availability and says how many remain', async () => {
    const f = await stocked(2);
    const { POST } = await import('@/app/api/v1/cart/items/route');

    const res = await POST(
      request('/api/v1/cart/items', {
        method: 'POST',
        body: { variantId: f.variantId, quantity: 9 },
      }),
      noParams
    );
    const payload = await res.json();

    expect(res.ok).toBe(false);
    expect(payload.error.details.available).toBe(2);
    expect(payload.error.code).toBe('INSUFFICIENT_STOCK');
  });

  it('ignores a client-supplied price entirely', async () => {
    const f = await stocked();
    const g = guestCookie();

    const { POST } = await import('@/app/api/v1/cart/items/route');
    await POST(
      request('/api/v1/cart/items', {
        method: 'POST',
        cookie: g.cookie,
        body: { variantId: f.variantId, quantity: 1, unitPrice: '0.01', price: 1 },
      }),
      noParams
    );

    const view = await getCartView({ kind: 'guest', tokenHash: g.tokenHash });
    expect(Number(view.lines[0].unitPrice)).toBe(10_000);
  });
});

describe('cart API — operations leave inventory alone', () => {
  it('adds, updates, removes and clears without moving stock', async () => {
    const f = await stocked(10);
    const g = guestCookie();
    const before = await readBalance(f.variantId, f.warehouseId);

    const { POST, PATCH, DELETE } = await import('@/app/api/v1/cart/items/route');
    const { POST: CLEAR } = await import('@/app/api/v1/cart/clear/route');

    await POST(
      request('/api/v1/cart/items', {
        method: 'POST',
        cookie: g.cookie,
        body: { variantId: f.variantId, quantity: 3 },
      }),
      noParams
    );
    await PATCH(
      request('/api/v1/cart/items', {
        method: 'PATCH',
        cookie: g.cookie,
        body: { variantId: f.variantId, quantity: 5 },
      }),
      noParams
    );
    await DELETE(
      request('/api/v1/cart/items', {
        method: 'DELETE',
        cookie: g.cookie,
        body: { variantId: f.variantId },
      }),
      noParams
    );
    await CLEAR(request('/api/v1/cart/clear', { method: 'POST', cookie: g.cookie }), noParams);

    const after = await readBalance(f.variantId, f.warehouseId);
    expect(after!.onHand).toBe(before!.onHand);
    expect(after!.reserved).toBe(before!.reserved);
  });
});

describe('wishlist API', () => {
  it('saves and lists for a guest', async () => {
    const f = await stocked();
    const g = guestCookie();

    const { POST } = await import('@/app/api/v1/wishlist/items/route');
    const res = await POST(
      request('/api/v1/wishlist/items', {
        method: 'POST',
        cookie: g.cookie,
        body: { productId: f.product.id },
      }),
      noParams
    );
    const payload = await res.json();

    expect(res.status).toBe(201);
    expect(payload.data.items).toHaveLength(1);
  });

  it('keeps two customers wishlists isolated', async () => {
    const f = await stocked();
    const a = await signedInAs(ROLES.CUSTOMER);
    const b = await signedInAs(ROLES.CUSTOMER);

    const { POST } = await import('@/app/api/v1/wishlist/items/route');
    await POST(
      request('/api/v1/wishlist/items', {
        method: 'POST',
        cookie: a.cookie,
        body: { productId: f.product.id },
      }),
      noParams
    );

    const { GET } = await import('@/app/api/v1/wishlist/route');
    const bList = await (
      await GET(request('/api/v1/wishlist', { cookie: b.cookie }), noParams)
    ).json();
    expect(bList.data.items).toEqual([]);
  });

  it('cannot remove another customer saved item', async () => {
    const f = await stocked();
    const a = await signedInAs(ROLES.CUSTOMER);
    const b = await signedInAs(ROLES.CUSTOMER);

    const { POST, DELETE } = await import('@/app/api/v1/wishlist/items/route');
    await POST(
      request('/api/v1/wishlist/items', {
        method: 'POST',
        cookie: a.cookie,
        body: { productId: f.product.id },
      }),
      noParams
    );

    const res = await DELETE(
      request('/api/v1/wishlist/items', {
        method: 'DELETE',
        cookie: b.cookie,
        body: { productId: f.product.id },
      }),
      noParams
    );
    const payload = await res.json();
    expect(payload.data.removed).toBe(false);

    const { GET } = await import('@/app/api/v1/wishlist/route');
    const aList = await (
      await GET(request('/api/v1/wishlist', { cookie: a.cookie }), noParams)
    ).json();
    expect(aList.data.items).toHaveLength(1);
  });

  it('refuses to move a product with real options without a choice', async () => {
    const f = await stocked(5, 2);
    const g = guestCookie();

    const { POST: save } = await import('@/app/api/v1/wishlist/items/route');
    await save(
      request('/api/v1/wishlist/items', {
        method: 'POST',
        cookie: g.cookie,
        body: { productId: f.product.id },
      }),
      noParams
    );

    const { POST: move } = await import('@/app/api/v1/wishlist/move-to-cart/route');
    const res = await move(
      request('/api/v1/wishlist/move-to-cart', {
        method: 'POST',
        cookie: g.cookie,
        body: { productId: f.product.id, quantity: 1 },
      }),
      noParams
    );

    expect(res.status).toBe(422);
    const payload = await res.json();
    expect(payload.error.details.requiresVariantSelection).toBe(true);
  });

  it('moves a chosen variant into the bag and returns both views', async () => {
    const f = await stocked(5, 2);
    const g = guestCookie();

    const { POST: save } = await import('@/app/api/v1/wishlist/items/route');
    await save(
      request('/api/v1/wishlist/items', {
        method: 'POST',
        cookie: g.cookie,
        body: { productId: f.product.id },
      }),
      noParams
    );

    const { POST: move } = await import('@/app/api/v1/wishlist/move-to-cart/route');
    const res = await move(
      request('/api/v1/wishlist/move-to-cart', {
        method: 'POST',
        cookie: g.cookie,
        body: { productId: f.product.id, variantId: f.variants[0].id, quantity: 2 },
      }),
      noParams
    );
    const payload = await res.json();

    expect(res.status).toBe(200);
    expect(payload.data.cart.lines[0].quantity).toBe(2);
    expect(payload.data.items).toEqual([]);
  });
});
