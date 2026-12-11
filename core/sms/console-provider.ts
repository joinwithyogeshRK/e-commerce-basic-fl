import type { SmsMessage, SmsProvider, SmsResult } from './types';
import { log } from '../observability/context';
import { isProduction } from '../config/env';
import { maskPhone } from '../security/otp';

/**
 * Development adapter.
 *
 * Writes the message to the application log instead of sending anything. This
 * is the ONLY adapter implemented right now — no SMS is delivered to a real
 * handset by this codebase today.
 *
 * It refuses to run in production. A silent no-op in production would look
 * exactly like a working integration right up until customers cannot sign in.
 */
export class ConsoleSmsProvider implements SmsProvider {
  readonly name = 'console';

  isConfigured(): boolean {
    return !isProduction;
  }

  async send(message: SmsMessage): Promise<SmsResult> {
    if (isProduction) {
      return {
        status: 'failed',
        provider: this.name,
        error: 'The console SMS adapter is not permitted in production',
        retryable: false,
      };
    }

    const messageId = `console_${Date.now().toString(36)}`;

    // The body carries the OTP, so it is logged at debug and the destination
    // is masked. Never log this at info in a shared environment.
    log().debug('sms.console_delivery', {
      to: maskPhone(message.to),
      messageId,
      body: message.body,
    });

    console.warn(`\n  ┌─ SMS (console adapter — nothing was actually sent)\n  │  to:   ${message.to}\n  │  body: ${message.body}\n  └─\n`);

    return { status: 'sent', provider: this.name, messageId };
  }
}
