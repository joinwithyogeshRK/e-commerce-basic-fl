import { afterEach, describe, expect, it, vi } from 'vitest';
import { Fast2SmsProvider, toIndianNational } from '@/core/sms/fast2sms-provider';
import { MockSmsProvider } from '@/core/sms/mock-provider';
import type { SmsMessage } from '@/core/sms/types';

/**
 * Fast2SMS adapter tests.
 *
 * `fetch` is stubbed throughout — no request leaves the machine and no SMS
 * credit is ever spent. Every response body below is the shape documented at
 * docs.fast2sms.com, not an invented one.
 */

const ORIGINAL_ENV = { ...process.env };

/**
 * `core/config/env.ts` validates once at import, so credentials are seeded in
 * tests/helpers/setup.ts before any module loads. Cases that need a *missing*
 * credential therefore reset the module registry and re-import.
 */
const message: SmsMessage = {
  to: '+919876543210',
  body: '123456 is your code',
  variables: ['123456'],
  reference: 'challenge-1',
};

function stubFetch(body: unknown, init: { status?: number; json?: boolean } = {}) {
  const spy = vi.fn(async () =>
    init.json === false
      ? new Response('<html>gateway error</html>', { status: init.status ?? 502 })
      : new Response(JSON.stringify(body), {
          status: init.status ?? 200,
          headers: { 'content-type': 'application/json' },
        })
  );
  vi.stubGlobal('fetch', spy);
  return spy;
}

describe('Fast2SMS provider', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    process.env = { ...ORIGINAL_ENV };
  });

  /* ---------------- phone format ---------------- */

  it('converts an Indian E.164 number to the documented 10-digit form', () => {
    expect(toIndianNational('+919876543210')).toBe('9876543210');
  });

  it('refuses destinations the documented API cannot accept', () => {
    // The API documents `numbers` as a 10-digit Indian mobile. Anything else
    // must fail loudly rather than be mangled into a silent non-delivery.
    expect(toIndianNational('+447712345678')).toBeNull();
    expect(toIndianNational('+14155552671')).toBeNull();
    expect(toIndianNational('9876543210')).toBeNull();
  });

  it('returns a non-retryable failure for a non-Indian destination', async () => {
    stubFetch({ return: true, request_id: 'x', message: ['ok'] });
    const result = await new Fast2SmsProvider().send({ ...message, to: '+447712345678' });
    expect(result).toMatchObject({
      status: 'failed',
      error: 'unsupported_destination_country',
      retryable: false,
    });
  });

  /* ---------------- request shape ---------------- */

  it('sends the documented DLT payload with the key in the Authorization header', async () => {
    const spy = stubFetch({ return: true, request_id: 'lwdtp7cjyqxvfe9', message: ['Message sent successfully'] });
    await new Fast2SmsProvider().send(message);

    const [url, init] = spy.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://www.fast2sms.com/dev/bulkV2');
    expect(init.method).toBe('POST');

    const headers = init.headers as Record<string, string>;
    // Documented format: the raw key, no scheme prefix.
    expect(headers.Authorization).toBe('test_key_abcdefghijklmnop');
    expect(headers['Content-Type']).toBe('application/json');

    expect(JSON.parse(init.body as string)).toEqual({
      route: 'dlt',
      sender_id: 'FSTSMS',
      message: '111111',
      variables_values: '123456',
      numbers: '9876543210',
    });
  });

  it('never puts the OTP or the API key in the URL', async () => {
    const spy = stubFetch({ return: true, request_id: 'r', message: ['ok'] });
    await new Fast2SmsProvider().send(message);
    const [url] = spy.mock.calls[0] as unknown as [string];
    expect(url).not.toContain('123456');
    expect(url).not.toContain('test_key');
  });

  it('reports acceptance as accepted — never sent or delivered', async () => {
    // Fast2SMS acknowledges acceptance for delivery, not handset receipt.
    // Only a delivery report may ever move a message to `delivered`.
    stubFetch({ return: true, request_id: 'lwdtp7cjyqxvfe9', message: ['Message sent successfully'] });
    const result = await new Fast2SmsProvider().send(message);
    expect(result).toEqual({ status: 'accepted', provider: 'fast2sms', messageId: 'lwdtp7cjyqxvfe9' });
  });

  /* ---------------- response validation ---------------- */

  it('treats HTTP 200 with return:false as a failure', async () => {
    // The body is the authority, not the status line.
    stubFetch({ return: false, status_code: 412, message: 'Invalid Authentication, Check Authorization Key' });
    const result = await new Fast2SmsProvider().send(message);
    expect(result.status).toBe('failed');
    expect(result).toMatchObject({ retryable: false });
    if (result.status === 'failed') expect(result.error).toContain('412');
  });

  it.each([
    [416, 'You don’t have sufficient wallet balance'],
    [424, 'Invalid Message ID (or Template, Entity ID)'],
    [427, 'Number blocked in Fast2SMS DND list'],
    [996, 'Before using OTP Message API, complete website verification'],
    [998, 'Route is blocked in your account, use DLT SMS route.'],
    [999, 'You need to complete one transaction of 100 INR or more'],
  ])('does not retry documented permanent failure %i', async (statusCode, msg) => {
    stubFetch({ return: false, status_code: statusCode, message: msg }, { status: 400 });
    const result = await new Fast2SmsProvider().send(message);
    expect(result).toMatchObject({ status: 'failed', retryable: false });
  });

  it('marks an upstream 5xx as retryable', async () => {
    stubFetch({ return: false, message: 'upstream unavailable' }, { status: 503 });
    const result = await new Fast2SmsProvider().send(message);
    expect(result).toMatchObject({ status: 'failed', retryable: true });
  });

  it('survives a non-JSON body instead of throwing', async () => {
    stubFetch(null, { status: 502, json: false });
    const result = await new Fast2SmsProvider().send(message);
    expect(result).toMatchObject({ status: 'failed', retryable: true });
  });

  it('treats a network error as a retryable failure, not an exception', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed'); }));
    const result = await new Fast2SmsProvider().send(message);
    expect(result).toMatchObject({ status: 'failed', error: 'network_error', retryable: true });
  });

  it('times out rather than hanging the sign-in request', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_u: string, init: RequestInit) => {
      const e = new Error('aborted');
      e.name = 'AbortError';
      void init;
      throw e;
    }));
    const result = await new Fast2SmsProvider().send(message);
    expect(result).toMatchObject({ status: 'failed', error: 'timeout', retryable: true });
  });

  /* ---------------- configuration ---------------- */

  it('reports itself unconfigured when any credential is missing', async () => {
    for (const key of ['FAST2SMS_API_KEY', 'FAST2SMS_SENDER_ID', 'FAST2SMS_MESSAGE_ID']) {
      const saved = process.env[key];
      delete process.env[key];
      vi.resetModules();
      const { Fast2SmsProvider: P } = await import('@/core/sms/fast2sms-provider');
      expect(new P().isConfigured(), `${key} missing`).toBe(false);
      process.env[key] = saved;
    }
    vi.resetModules();
  });

  it('fails closed when unconfigured — never silently falls back to mock', async () => {
    const saved = process.env.FAST2SMS_API_KEY;
    delete process.env.FAST2SMS_API_KEY;
    vi.resetModules();
    const { Fast2SmsProvider: P } = await import('@/core/sms/fast2sms-provider');
    const spy = stubFetch({ return: true, request_id: 'r', message: ['ok'] });
    const result = await new P().send(message);
    expect(result).toMatchObject({ status: 'failed', error: 'provider_not_configured' });
    expect(spy).not.toHaveBeenCalled();
    process.env.FAST2SMS_API_KEY = saved;
    vi.resetModules();
  });

  it('refuses to send without template variables on the DLT route', async () => {
    const spy = stubFetch({ return: true, request_id: 'r', message: ['ok'] });
    const result = await new Fast2SmsProvider().send({ ...message, variables: undefined });
    expect(result).toMatchObject({ status: 'failed', error: 'missing_template_variables' });
    expect(spy).not.toHaveBeenCalled();
  });
});

describe('Mock provider', () => {
  it('accepts a message and reports success without any network call', async () => {
    const spy = vi.fn();
    vi.stubGlobal('fetch', spy);
    const result = await new MockSmsProvider().send(message);
    // `accepted`, not `sent`: the mock delivered nothing to a handset.
    expect(result).toMatchObject({ status: 'accepted', provider: 'mock' });
    expect(spy).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('is configured in development', () => {
    expect(new MockSmsProvider().isConfigured()).toBe(true);
  });
});
