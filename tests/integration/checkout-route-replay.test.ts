import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import { POST } from '@/app/api/v1/checkout/place/route';
import { createSession, SESSION_COOKIE } from '@/core/security/session';
import { configuredCheckout, createCheckoutFixture, ensureRoles, resetDatabase, teardown } from '../helpers/db';

/**
 * The checkout ROUTE, replayed.
 *
 * Every other replay assertion in this suite calls the service. That is why a
 * 500 shipped: `withTransactionalIdempotency` returns the stored response
 * parsed back out of JSONB, so `reservationExpiresAt` was a `Date` on the
 * first call and a `string` on the replay, and the route called
 * `.toISOString()` on it. The service never saw the difference. Only the
 * route did, and nothing exercised the route.
 *
 * These tests go through the HTTP handler for that reason. Asserting on the
 * service here would reproduce the original blind spot exactly.
 */

beforeAll(ensureRoles);
beforeEach(resetDatabase);
afterAll(teardown);

/**
 * A `NextRequest`, not a plain `Request` — the route wrapper reads
 * `req.cookies.get(...)` to resolve the session, which only exists on the
 * Next type. Checkout requires authentication, so the session cookie is a
 * real one from `createSession` rather than a hand-written principal.
 */
function placeRequest(body: unknown, idempotencyKey: string, sessionToken: string): NextRequest {
  const req = new NextRequest('http://localhost/api/v1/checkout/place', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'idempotency-key': idempotencyKey,
      'x-forwarded-for': '203.0.113.7',
    },
    body: JSON.stringify(body),
  });
  req.cookies.set(SESSION_COOKIE, sessionToken);
  return req;
}

const ctx = { params: Promise.resolve({}) } as never;

describe('POST /api/v1/checkout/place, replayed', () => {
  it('replays the first order instead of failing', async () => {
    await configuredCheckout(async () => {
      const f = await createCheckoutFixture();
      const { token } = await createSession(f.userId);

      const body = { addressId: f.addressId, operationKey: `op-${randomUUID()}` };
      const key = `key-${randomUUID()}`;

      const first = await POST(placeRequest(body, key, token), ctx);
      const firstJson = await first.json();

      expect(first.status).toBe(201);
      expect(firstJson.ok).toBe(true);
      expect(firstJson.data.replayed).toBe(false);

      // The same submission again — a double-tap, or a retry on a flaky
      // connection. This is the call that used to return 500.
      const second = await POST(placeRequest(body, key, token), ctx);
      const secondJson = await second.json();

      expect(second.status).toBe(201);
      expect(secondJson.ok).toBe(true);
      expect(secondJson.data.orderNumber).toBe(firstJson.data.orderNumber);
      expect(secondJson.data.replayed).toBe(true);
    });
  });

  it('serialises reservationExpiresAt identically on both paths', async () => {
    await configuredCheckout(async () => {
      const f = await createCheckoutFixture();
      const { token } = await createSession(f.userId);
      const body = { addressId: f.addressId, operationKey: `op-${randomUUID()}` };
      const key = `key-${randomUUID()}`;

      const first = await (await POST(placeRequest(body, key, token), ctx)).json();
      const second = await (await POST(placeRequest(body, key, token), ctx)).json();

      // The specific regression: a live `Date` on one path and a parsed
      // string on the other. Both must be the same ISO string.
      expect(typeof first.data.reservationExpiresAt).toBe('string');
      expect(typeof second.data.reservationExpiresAt).toBe('string');
      expect(second.data.reservationExpiresAt).toBe(first.data.reservationExpiresAt);
      expect(() => new Date(first.data.reservationExpiresAt).toISOString()).not.toThrow();
    });
  });
});
