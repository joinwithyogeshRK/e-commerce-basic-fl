import { describe, expect, it, vi } from 'vitest';

/**
 * The startup guard that refused to boot on mock SMS in production was moved
 * to send time. This proves the send-time refusal is real, so that move lost
 * no protection: a production build with mock SMS must never report a code
 * as delivered.
 */
describe('mock SMS in production', () => {
  it('refuses to send and never reports success', async () => {
    vi.resetModules();
    vi.doMock('@/core/config/env', () => ({ isProduction: true, env: { APP_ENV: 'production' } }));
    vi.doMock('@/core/observability/context', () => ({ log: () => ({ debug: () => {} }) }));
    vi.doMock('@/core/security/otp', () => ({ maskPhone: () => '+91*****000' }));

    const { MockSmsProvider } = await import('@/core/sms/mock-provider');
    const provider = new MockSmsProvider();

    expect(provider.isConfigured()).toBe(false);

    const result = await provider.send({ to: '+919876500000', body: '123456 is your code' } as never);

    // `SmsResult` is a discriminated union; narrow on status before reading
    // the failure fields, so this asserts the shape as well as the values.
    expect(result.status).toBe('failed');
    if (result.status !== 'failed') throw new Error('expected a failed result');
    expect(result.retryable).toBe(false);
    expect(String(result.error)).toMatch(/not permitted in production/i);
  });
});
