/**
 * Why "Place order" cannot be pressed, in one sentence.
 *
 * ── The bug this exists to prevent ─────────────────────────────────────────
 * The checkout page used to disable the button on `issues.length > 0`,
 * re-deriving a judgement the server had already made — and disagreeing with
 * it. `price_changed` is an advisory issue that `quoteCheckout` deliberately
 * excludes from `placeable`: the customer is told the price moved and may
 * still buy at the price shown. The page treated it as fatal, so a bag
 * holding one re-priced item could never be ordered, and the only thing on
 * screen was a dim button and a line of reassuring text underneath.
 *
 * It also failed in the ordinary case. A customer with no saved address had
 * no address selected, so the button was dead on arrival with nothing
 * saying why.
 *
 * So: the server decides whether the bag can be ordered, this decides
 * whether the page has what it needs, and the result is a sentence rather
 * than a boolean — because a disabled control that does not say why is
 * indistinguishable from a broken one.
 */

export type BlockerInput = {
  /** The address the customer picked, if any. This page's own state. */
  selectedAddressId: string | null;
  /** How many addresses they have to pick from. */
  addressCount: number;
  /**
   * The server's own answer. `undefined` means the quote did not say, in
   * which case this does not guess — the button stays live and `placeOrder`
   * refuses with a real message if something is genuinely wrong. A dead
   * button is a worse failure than a rejected request.
   */
  placeable: boolean | undefined;
  /** Problems the quote listed, already reduced to messages. */
  issueCount: number;
  /** Set when the courier could not price this delivery. */
  deliveryUnavailable?: string | null;
};

export function checkoutBlocker(input: BlockerInput): string | null {
  if (!input.selectedAddressId) {
    return input.addressCount > 0
      ? 'Choose a delivery address above to continue.'
      : 'Add a delivery address above to continue.';
  }

  if (input.placeable === false) {
    if (input.issueCount > 0) return 'Fix the problems listed above to continue.';
    // Delivery is the other thing that makes a priced bag unplaceable, and
    // its own message says far more than a generic line would.
    return input.deliveryUnavailable ?? 'This order cannot be placed yet — see the details above.';
  }

  return null;
}
