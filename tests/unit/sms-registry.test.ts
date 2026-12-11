import { afterEach, describe, expect, it, vi } from 'vitest';
import { sendSms, setSmsProvider } from '@/core/sms';
import type { SmsProvider } from '@/core/sms';

/**
 * Registry and selection.
 *
 * The point of the abstraction is that authentication never names a vendor.
 * These tests pin that: provider choice is configuration, and a failing
 * provider yields a value rather than an exception.
 */

const ORIGINAL_ENV = { ...process.env };

describe('SMS provider selection', () => {
  afterEach(() => {
    setSmsProvider(null);
    process.env = { ...ORIGINAL_ENV };
    vi.resetModules();
  });

  it('resolves fast2sms when configured', async () => {
    process.env.SMS_PROVIDER = 'fast2sms';
    process.env.SMS_MOCK_MODE = 'false';
    vi.resetModules();
    const { getSmsProvider } = await import('@/core/sms');
    expect(getSmsProvider().name).toBe('fast2sms');
  });

  it('resolves mock when SMS_PROVIDER=mock', async () => {
    process.env.SMS_PROVIDER = 'mock';
    process.env.SMS_MOCK_MODE = 'false';
    vi.resetModules();
    const { getSmsProvider } = await import('@/core/sms');
    expect(getSmsProvider().name).toBe('mock');
  });

  it('SMS_MOCK_MODE overrides the provider key', async () => {
    process.env.SMS_PROVIDER = 'fast2sms';
    process.env.SMS_MOCK_MODE = 'true';
    vi.resetModules();
    const { getSmsProvider } = await import('@/core/sms');
    expect(getSmsProvider().name).toBe('mock');
  });

  it('throws a useful error for an unknown provider key', async () => {
    process.env.SMS_PROVIDER = 'nope';
    process.env.SMS_MOCK_MODE = 'false';
    vi.resetModules();
    const { getSmsProvider } = await import('@/core/sms');
    expect(() => getSmsProvider()).toThrow(/not registered/);
  });

  it('turns a provider exception into a failed result, never a throw', async () => {
    const exploding: SmsProvider = {
      name: 'exploding',
      isConfigured: () => true,
      send: async () => {
        throw new Error('boom');
      },
    };
    setSmsProvider(exploding);
    const result = await sendSms({ to: '+919876543210', body: 'x', variables: ['1'] });
    expect(result).toMatchObject({ status: 'failed', provider: 'exploding', retryable: true });
  });

  it('short-circuits an unconfigured provider without calling it', async () => {
    const send = vi.fn();
    setSmsProvider({ name: 'unconfigured', isConfigured: () => false, send });
    const result = await sendSms({ to: '+919876543210', body: 'x' });
    expect(result).toMatchObject({ status: 'failed', error: 'provider_not_configured' });
    expect(send).not.toHaveBeenCalled();
  });
});
