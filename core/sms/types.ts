/**
 * SMS delivery contract.
 *
 * Authentication depends on this interface, never on a vendor SDK. OTP
 * generation, storage and verification are complete without any provider
 * configured: delivery is a side effect of `requestOtp`, not a step inside
 * verification. A provider outage therefore degrades delivery — it does not
 * break the ability to verify a code already in a customer's hand.
 */

export type SmsMessage = {
  /** E.164 destination. */
  to: string;
  /**
   * Rendered message text. Used by providers that accept free-form content.
   * Template-based providers ignore it in favour of `variables`.
   */
  body: string;
  /**
   * Ordered values for a pre-approved template's placeholders.
   *
   * Indian DLT regulation forbids sending arbitrary transactional text: the
   * template is registered with the regulator and the API receives only a
   * template id plus its variable values. Carrying both shapes keeps the
   * interface provider-independent — a free-text provider reads `body`, a
   * template provider reads `variables` — without either leaking into the
   * authentication service.
   */
  variables?: string[];
  /** Correlates a provider callback back to our challenge row. */
  reference?: string;
};

export type SmsResult =
  | { status: 'sent'; provider: string; messageId: string }
  | { status: 'queued'; provider: string; messageId: string }
  | { status: 'failed'; provider: string; error: string; retryable: boolean };

export interface SmsProvider {
  readonly name: string;
  /** Must never throw: delivery failure is a value, not an exception. */
  send(message: SmsMessage): Promise<SmsResult>;
  /** Reports whether the provider has the configuration it needs. */
  isConfigured(): boolean;
}
