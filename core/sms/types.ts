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
  /**
   * Values the provider echoes back in its delivery report. Fast2SMS maps
   * these to udf1/udf2; other providers have equivalent passthrough fields.
   * They carry an id and an HMAC — never the OTP.
   */
  correlationId?: string;
  correlationSignature?: string;
};

/**
 * The outcome of handing a message to a provider.
 *
 * There is deliberately no `sent` or `delivered` member. No SMS gateway can
 * confirm handset receipt synchronously — the HTTP response only says the
 * request was accepted for delivery. Conflating the two is how a system ends
 * up telling a customer "we sent you a code" when the carrier dropped it.
 *
 * Handset receipt arrives later and asynchronously, via a delivery report.
 */
export type SmsResult =
  | {
      status: 'accepted';
      provider: string;
      /** Provider-side correlation id; the key a delivery report arrives under. */
      messageId: string;
    }
  | { status: 'failed'; provider: string; error: string; retryable: boolean };

export interface SmsProvider {
  readonly name: string;
  /** Must never throw: delivery failure is a value, not an exception. */
  send(message: SmsMessage): Promise<SmsResult>;
  /** Reports whether the provider has the configuration it needs. */
  isConfigured(): boolean;
}
