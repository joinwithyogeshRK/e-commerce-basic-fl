import type { SmsMessage, SmsProvider, SmsResult } from './types';
import { log } from '../observability/context';
import { isProduction } from '../config/env';
import { maskPhone } from '../security/otp';

/**
 * Mock adapter for development and automated tests.
 *
 * Writes the message to the application log and to stderr instead of sending
 * anything, so the OTP flow is fully exercisable without spending SMS credits.
 *
 * It refuses to run in production. A silent fallback to mock delivery would
 * look exactly like a working integration right up until customers cannot sign
 * in — so this returns a hard failure rather than pretending to succeed.
 */
export class MockSmsProvider implements SmsProvider {
  readonly name = 'mock';

  isConfigured(): boolean {
    return !isProduction;
  }

  async send(message: SmsMessage): Promise<SmsResult> {
    if (isProduction) {
      return {
        status: 'failed',
        provider: this.name,
        error: 'The mock SMS adapter is not permitted in production',
        retryable: false,
      };
    }

    const messageId = `mock_${Date.now().toString(36)}`;

    // The body carries the OTP, so it is logged at debug and the destination
    // is masked. Never log this at info in a shared environment.
    log().debug('sms.mock_delivery', {
      to: maskPhone(message.to),
      messageId,
      body: message.body,
    });

    // Printed so a developer can read the code without tailing structured
    // logs. This is the documented way to retrieve a test OTP.
    console.warn(
      `\n  ┌─ MOCK SMS — nothing was actually sent\n` +
        `  │  to:   ${message.to}\n` +
        `  │  body: ${message.body}\n` +
        (message.variables ? `  │  vars: ${message.variables.join(' | ')}\n` : '') +
        `  └─\n`
    );

    // `accepted`, not `sent`: the mock delivered nothing to a handset.
    return { status: 'accepted', provider: this.name, messageId };
  }
}
