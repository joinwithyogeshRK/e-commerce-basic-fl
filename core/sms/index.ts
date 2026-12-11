import { ConsoleSmsProvider } from './console-provider';
import type { SmsMessage, SmsProvider, SmsResult } from './types';
import { env } from '../config/env';
import { log } from '../observability/context';
import { maskPhone } from '../security/otp';

export type { SmsMessage, SmsProvider, SmsResult } from './types';

/**
 * Provider registry.
 *
 * Selecting a provider is configuration, not a code change. To add Twilio or
 * MSG91: implement `SmsProvider`, register it below, set `SMS_PROVIDER`. No
 * authentication code is touched.
 *
 *   Twilio   TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM_NUMBER
 *            POST https://api.twilio.com/2010-04-01/Accounts/{sid}/Messages.json
 *   MSG91    MSG91_AUTH_KEY, MSG91_SENDER_ID, MSG91_TEMPLATE_ID   (India, DLT)
 *   AWS SNS  AWS_REGION + IAM role; SNS Publish with an SMS attribute
 *
 * India additionally requires DLT registration of the sender ID and the exact
 * message template before any transactional SMS is delivered. That is an
 * account-level prerequisite, not something this code can satisfy.
 */

const registry: Record<string, () => SmsProvider> = {
  console: () => new ConsoleSmsProvider(),
};

let instance: SmsProvider | null = null;

export function getSmsProvider(): SmsProvider {
  if (instance) return instance;

  const key = env.SMS_PROVIDER;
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
 * Sends and never throws.
 *
 * Delivery failure must not abort an OTP request that has already been
 * recorded — the challenge is valid regardless, and surfacing a provider error
 * to an unauthenticated caller would leak infrastructure detail.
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
