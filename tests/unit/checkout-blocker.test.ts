import { describe, expect, it } from 'vitest';
import { checkoutBlocker } from '@/lib/checkout-blocker';

/**
 * Whether checkout's final button works, and what it says when it does not.
 *
 * ── The two reported failures ──────────────────────────────────────────────
 * A customer signed in, filled a bag, reached checkout and could not press
 * Place order. They had no saved address, so nothing was selected, so the
 * button was disabled — and the line under it read "Stock is reserved for
 * you as soon as the order is placed", which describes a button that works.
 *
 * The second is quieter and worse. The page disabled the button whenever the
 * quote reported any issue at all, including `price_changed`, which the
 * server deliberately treats as advisory and still allows through. A bag
 * containing one re-priced item was therefore permanently unorderable, by a
 * rule the server did not agree with and no screen admitted to.
 */

const base = {
  selectedAddressId: 'addr-1',
  addressCount: 1,
  placeable: true as boolean | undefined,
  issueCount: 0,
};

describe('when the order can be placed', () => {
  it('blocks nothing', () => {
    expect(checkoutBlocker(base)).toBeNull();
  });

  it('still allows it when the only issue is advisory', () => {
    // `price_changed` appears in `issues` and is excluded from `placeable`
    // by the server. The page must follow the server, not the list.
    expect(checkoutBlocker({ ...base, placeable: true, issueCount: 1 })).toBeNull();
  });

  it('does not guess when the quote did not say', () => {
    // An older or partial payload. A live button that the server may reject
    // with a real message beats a dead one that explains nothing.
    expect(checkoutBlocker({ ...base, placeable: undefined, issueCount: 2 })).toBeNull();
  });
});

describe('when there is no address', () => {
  it('tells a first-time customer to add one', () => {
    expect(
      checkoutBlocker({ ...base, selectedAddressId: null, addressCount: 0 })
    ).toBe('Add a delivery address above to continue.');
  });

  it('tells a returning customer to choose one', () => {
    expect(
      checkoutBlocker({ ...base, selectedAddressId: null, addressCount: 3 })
    ).toBe('Choose a delivery address above to continue.');
  });

  it('says so before anything else, because it is this page’s own fault', () => {
    const message = checkoutBlocker({
      ...base,
      selectedAddressId: null,
      addressCount: 0,
      placeable: false,
      issueCount: 4,
    });
    expect(message).toMatch(/address/);
  });
});

describe('when the server says no', () => {
  it('points at the problems it has already listed', () => {
    expect(checkoutBlocker({ ...base, placeable: false, issueCount: 2 })).toBe(
      'Fix the problems listed above to continue.'
    );
  });

  it('gives the courier’s own reason when delivery could not be priced', () => {
    expect(
      checkoutBlocker({
        ...base,
        placeable: false,
        issueCount: 0,
        deliveryUnavailable: 'We do not deliver to 110001 yet.',
      })
    ).toBe('We do not deliver to 110001 yet.');
  });

  it('never leaves a disabled button without a reason', () => {
    // Unconfigured tax or shipping makes a quote unplaceable with no issue
    // list and no delivery message. The button must still say something.
    const message = checkoutBlocker({ ...base, placeable: false, issueCount: 0 });
    expect(message).toBeTruthy();
    expect(message).not.toBe('');
  });
});
