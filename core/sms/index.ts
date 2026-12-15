import { Fast2SmsProvider } from './fast2sms-provider';
import { MockSmsProvider } from './mock-provider';
import type { SmsMessage, SmsProvider, SmsResult } from './types';
import { env } from '../config/env';
import { log } from '../observability/context';
import { maskPhone } from '../security/otp';

export type { SmsMessage, SmsProvider, SmsResult } from './types';

/**
 * Provider registry.
 *
 * Selecting a provider is configuration, not a code change: implement
 * `SmsProvider`, register it below, set `SMS_PROVIDER`. No authentication code
 * is touched. Fast2SMS is the current provider; swapping to Twilio, AWS SNS or
 * another vendor is a new entry here plus an environment change.
 *
 * India requires DLT registration of the sender ID and of the exact message
 * template before any transactional SMS is delivered. That is an account-level
 * prerequisite no code can satisfy — see docs/ARCHITECTURE.md §12.
 */

const registry: Record<string, () => SmsProvider> = {
  mock: () => new MockSmsProvider(),
  fast2sms: () => new Fast2SmsProvider(),
};

let instance: SmsProvider | null = null;

export function getSmsProvider(): SmsProvider {
  if (instance) return instance;

  // SMS_MOCK_MODE is an explicit developer override. The environment
  // validator refuses it outside development, so it cannot reach production.
  const key = env.SMS_MOCK_MODE ? 'mock' : env.SMS_PROVIDER;
  const factory = registry[key];

  if (!factory) {
    const available = Object.keys(registry).join(', ');
    throw new Error(
      `SMS_PROVIDER="${key}" is not registered. Available: ${available}. ` +
        'Implement SmsProvider and add it to core/sms/index.ts.'
    );
  }

  instance = factory();
  return instance;
}

/** Test seam. */
export function setSmsProvider(provider: SmsProvider | null): void {
  instance = provider;
}

/**
 * Sends and never throws: delivery failure is a value, not an exception.
 *
 * That keeps the decision with the caller rather than here. `requestOtp`
 * records the failure and then refuses the request, because a customer told
 * "your code is on its way" when nothing was sent is worse off than one told
 * the service is unavailable. A provider's own error text never reaches that
 * caller — it stays in the challenge row, the auth event and this log.
 */
export async function sendSms(message: SmsMessage): Promise<SmsResult> {
  const provider = getSmsProvider();

  if (!provider.isConfigured()) {
    log().error('sms.provider_not_configured', { provider: provider.name });
    return {
      status: 'failed',
      provider: provider.name,
      error: 'provider_not_configured',
      retryable: false,
    };
  }

  try {
    const result = await provider.send(message);
    if (result.status === 'failed') {
      log().error('sms.delivery_failed', {
        provider: result.provider,
        to: maskPhone(message.to),
        error: result.error,
        retryable: result.retryable,
      });
    }
    return result;
  } catch (e) {
    log().error('sms.provider_threw', { provider: provider.name, error: e });
    return {
      status: 'failed',
      provider: provider.name,
      error: e instanceof Error ? e.message : 'unknown',
      retryable: true,
    };
  }
}
