import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import {
  createProductFixture,
  ensureRoles,
  resetDatabase,
  signedInAs,
  teardown,
} from '../helpers/db';
import { publishProduct } from '@/modules/catalog/product-service';
import { ROLES } from '@/core/security/rbac';

beforeAll(ensureRoles);
beforeEach(resetDatabase);
afterAll(teardown);

/**
 * HTTP-level authorisation.
 *
 * These call the exported route handlers directly, so the whole `route()`
 * wrapper runs: session resolution, RBAC, rate limiting, Zod validation. A
 * test that called the service layer instead would prove nothing about
 * whether the endpoint is actually protected.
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
const withParams = (p: Record<string, string>) => ({ params: Promise.resolve(p) });

const VALID_PRODUCT = {
  title: 'Authorisation Probe',
  description: 'A product used to probe authorisation.',
  variants: [{ sku: 'PROBE-1', price: '10.00' }],
};

describe('admin endpoints reject anonymous callers', () => {
  it('401s an unauthenticated product list', async () => {
    const { GET } = await import('@/app/api/v1/admin/products/route');
    const res = await GET(request('/api/v1/admin/products'), noParams);
    expect(res.status).toBe(401);
  });

  it('401s an unauthenticated product create', async () => {
    const { POST } = await import('@/app/api/v1/admin/products/route');
    const res = await POST(
      request('/api/v1/admin/products', {
        method: 'POST',
        body: VALID_PRODUCT,
        idempotencyKey: 'anon-create-key-1',
      }),
      noParams
    );
    expect(res.status).toBe(401);
  });

  it('401s an unauthenticated category create', async () => {
    const { POST } = await import('@/app/api/v1/admin/categories/route');
    const res = await POST(
      request('/api/v1/admin/categories', { method: 'POST', body: { name: 'Shirts' } }),
      noParams
    );
    expect(res.status).toBe(401);
  });
});

describe('admin endpoints enforce permissions, not just authentication', () => {
  it('403s a signed-in customer trying to list all products', async () => {
    const { cookie } = await signedInAs(ROLES.CUSTOMER);
    const { GET } = await import('@/app/api/v1/admin/products/route');

    const res = await GET(request('/api/v1/admin/products', { cookie }), noParams);
    expect(res.status).toBe(403);
  });

  it('403s a signed-in customer trying to create a product', async () => {
    const { cookie } = await signedInAs(ROLES.CUSTOMER);
    const { POST } = await import('@/app/api/v1/admin/products/route');

    const res = await POST(
      request('/api/v1/admin/products', {
        method: 'POST',
        cookie,
        body: VALID_PRODUCT,
        idempotencyKey: 'customer-create-key-1',
      }),
      noParams
    );
    expect(res.status).toBe(403);
  });

  it('403s a catalog manager trying to delete a product', async () => {
    // CATALOG_MANAGER may write and archive, but PRODUCT_DELETE is admin-only.
    const { cookie } = await signedInAs(ROLES.CATALOG_MANAGER);
    const product = await createProductFixture();
    const { DELETE } = await import('@/app/api/v1/admin/products/[productId]/route');

    const res = await DELETE(
      request(`/api/v1/admin/products/${product.id}`, { method: 'DELETE', cookie }),
      withParams({ productId: product.id })
    );
    expect(res.status).toBe(403);
  });

  it('allows a catalog manager to list products', async () => {
    const { cookie } = await signedInAs(ROLES.CATALOG_MANAGER);
    const { GET } = await import('@/app/api/v1/admin/products/route');

    const res = await GET(request('/api/v1/admin/products', { cookie }), noParams);
    expect(res.status).toBe(200);
  });

  it('allows an admin to delete a product', async () => {
    const { cookie } = await signedInAs(ROLES.ADMIN);
    const product = await createProductFixture();
    const { DELETE } = await import('@/app/api/v1/admin/products/[productId]/route');

    const res = await DELETE(
      request(`/api/v1/admin/products/${product.id}`, { method: 'DELETE', cookie }),
      withParams({ productId: product.id })
    );
    expect(res.status).toBe(200);
  });
});

describe('public endpoints', () => {
  it('serves the product list anonymously', async () => {
    const { GET } = await import('@/app/api/v1/catalog/products/route');
    const res = await GET(request('/api/v1/catalog/products'), noParams);
    expect(res.status).toBe(200);
  });

  it('never exposes a draft through the public detail endpoint', async () => {
    const product = await createProductFixture();
    const { GET } = await import('@/app/api/v1/catalog/products/[slug]/route');

    const res = await GET(
      request(`/api/v1/catalog/products/${product.slug}`),
      withParams({ slug: product.slug })
    );
    expect(res.status).toBe(404);
  });

  it('serves a published product', async () => {
    const product = await createProductFixture();
    await publishProduct(product.id, product.version, null);

    const { GET } = await import('@/app/api/v1/catalog/products/[slug]/route');
    const res = await GET(
      request(`/api/v1/catalog/products/${product.slug}`),
      withParams({ slug: product.slug })
    );
    expect(res.status).toBe(200);
  });
});

describe('input validation at the boundary', () => {
  // Validation failures are 422 (UNPROCESSABLE), not 400: the request was
  // well-formed JSON, the values in it were not acceptable.
  it('rejects an unparseable sort value', async () => {
    const { GET } = await import('@/app/api/v1/catalog/products/route');
    const res = await GET(request('/api/v1/catalog/products?sort=DROP+TABLE'), noParams);
    expect(res.status).toBe(422);
  });

  it('rejects a limit above the cap rather than honouring it', async () => {
    const { GET } = await import('@/app/api/v1/catalog/products/route');
    const res = await GET(request('/api/v1/catalog/products?limit=100000'), noParams);
    expect(res.status).toBe(422);
  });

  it('rejects a non-http image URL', async () => {
    const { cookie } = await signedInAs(ROLES.ADMIN);
    const product = await createProductFixture();
    const { POST } = await import('@/app/api/v1/admin/products/[productId]/images/route');

    const res = await POST(
      request(`/api/v1/admin/products/${product.id}/images`, {
        method: 'POST',
        cookie,
        body: { url: 'javascript:alert(1)' },
      }),
      withParams({ productId: product.id })
    );
    expect(res.status).toBe(422);
  });

  it('requires an idempotency key on product creation', async () => {
    const { cookie } = await signedInAs(ROLES.ADMIN);
    const { POST } = await import('@/app/api/v1/admin/products/route');

    const res = await POST(
      request('/api/v1/admin/products', { method: 'POST', cookie, body: VALID_PRODUCT }),
      noParams
    );
    expect(res.status).toBe(422);
  });

  it('replays an idempotent create instead of duplicating it', async () => {
    const { cookie } = await signedInAs(ROLES.ADMIN);
    const { POST } = await import('@/app/api/v1/admin/products/route');
    const key = 'idem-create-key-abc123';

    const first = await POST(
      request('/api/v1/admin/products', {
        method: 'POST',
        cookie,
        body: VALID_PRODUCT,
        idempotencyKey: key,
      }),
      noParams
    );
    const second = await POST(
      request('/api/v1/admin/products', {
        method: 'POST',
        cookie,
        body: VALID_PRODUCT,
        idempotencyKey: key,
      }),
      noParams
    );

    const a = await first.json();
    const b = await second.json();

    expect(first.status).toBe(201);
    expect(a.data.id).toBe(b.data.id);
    expect(second.headers.get('idempotent-replay')).toBe('true');
  });
});
