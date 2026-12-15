/**
 * The cart's load state, as a decision separated from React.
 *
 * `CartProvider` used one boolean, `loading`, and a cart that started EMPTY.
 * A failed read was swallowed on the stated reasoning that "an empty bag is a
 * much worse lie than a stale one" — correct, but it only protected the stale
 * case. On a FIRST load there is no previous cart to keep, so the state stayed
 * EMPTY while `loading` went false, and `/cart` rendered "YOUR BAG IS EMPTY"
 * to a customer whose bag had items in it.
 *
 * The missing distinction is between *never loaded* and *loaded and empty*.
 * Three states express it, and the transition is pure so it can be tested
 * without a DOM: this project has no component-test stack, and adding one as a
 * side effect of a bug fix is a bigger decision than the bug warrants.
 */

export type CartLoadStatus =
  /** No successful read yet. Render a skeleton, never an empty bag. */
  | 'loading'
  /** At least one successful read. `cart` is authoritative, possibly stale. */
  | 'ready'
  /** The first read failed. An error with a retry — NOT an empty bag. */
  | 'error';

export type CartLoadState<TCart> = {
  status: CartLoadStatus;
  cart: TCart;
};

export type CartLoadOutcome<TCart> = { ok: true; cart: TCart } | { ok: false };

/**
 * Applies the result of a cart read.
 *
 * A failure after a successful read keeps the last known cart and stays
 * `ready` — the original stale-over-empty intent, preserved. A failure before
 * any successful read becomes `error`, which is the case that was previously
 * indistinguishable from an empty bag.
 */
export function applyCartLoad<TCart>(
  previous: CartLoadState<TCart>,
  outcome: CartLoadOutcome<TCart>
): CartLoadState<TCart> {
  if (outcome.ok) return { status: 'ready', cart: outcome.cart };
  if (previous.status === 'ready') return previous;
  return { status: 'error', cart: previous.cart };
}
