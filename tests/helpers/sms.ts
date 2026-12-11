import { setSmsProvider } from '@/core/sms';
import type { SmsMessage, SmsProvider, SmsResult } from '@/core/sms';

/**
 * Recording SMS adapter.
 *
 * Keeps the OTP flow exercisable end-to-end without a provider, and lets a
 * test assert on what *would* have been delivered — including that delivery
 * failure does not break verification.
 */
export class RecordingSmsProvider implements SmsProvider {
  readonly name = 'recording';
  readonly sent: SmsMessage[] = [];
  mode: 'ok' | 'fail' | 'throw' = 'ok';

  isConfigured(): boolean {
    return true;
  }

  async send(message: SmsMessage): Promise<SmsResult> {
    this.sent.push(message);
    if (this.mode === 'throw') throw new Error('provider exploded');
    if (this.mode === 'fail') {
      return { status: 'failed', provider: this.name, error: 'carrier_rejected', retryable: true };
    }
    return { status: 'accepted', provider: this.name, messageId: `rec_${this.sent.length}` };
  }

  /** Extracts the code from the most recent message body. */
  lastCode(): string | null {
    const body = this.sent.at(-1)?.body ?? '';
    return body.match(/\b(\d{6})\b/)?.[1] ?? null;
  }

  reset() {
    this.sent.length = 0;
    this.mode = 'ok';
  }
}

export function installRecordingSms(): RecordingSmsProvider {
  const provider = new RecordingSmsProvider();
  setSmsProvider(provider);
  return provider;
}

export function restoreSmsProvider() {
  setSmsProvider(null);
}
