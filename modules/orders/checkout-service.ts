import { and, eq, inArray, sql } from 'drizzle-orm';
import { getDb, type Executor } from '@/core/db/client';
import { AppError } from '@/core/errors/app-error';
import {
  add,
  mixedCurrencyMessage,
  multiplyByQuantity,
  percentOf,
  resolveSingleCurrency,
  subtract,
  toNumericString,
  zero,
  type Minor,
} from '@/core/money';
import { productImages, productVariants, products } from '@/modules/catalog/schema';
import { inventory } from '@/modules/inventory/schema';
import { availableSql } from '@/modules/inventory/availability';
import { cartItems, carts } from '@/modules/cart/schema';
import { bundleDiscountFor, readBundleOffer, tierFor } from '@/modules/platform/bundle-offer';
import { getAddress } from '@/modules/identity/address-service';
import { withTransaction } from '@/core/db/transaction';
import { withTransactionalIdempotency } from '@/core/http/idempotency';
import { deriveOperationKey } from '@/modules/cart/idempotency';
import { priceDelivery } from './delivery-pricing';
import { validateCoupon } from '@/modules/promotions/coupon-service';
import { placeOrder, type PlacedOrder } from './order-service';
import {
  requireConfiguredCheckout,
  type CheckoutPolicy,
} from './checkout-config';
import { isRazorpayConfigured } from '@/modules/payments/razorpay';
import { resolveCheckoutPolicy } from '@/modules/platform/store-settings';

/** Idempotency namespace for order creation. */
export const CHECKOUT_SCOPE = 'orders.checkout';

/**
 * Checkout revalidation and pricing.
 *
 * ── The rule ───────────────────────────────────────────────────────────────
 * The client decides NOTHING. Not the price, not availability, not the
 * subtotal, not the total. It names a cart it owns and an address it owns;
 * every number is re-derived here from the database at the moment of
 * checkout. A body field called `total` would be ignored, and there is no
 * field to supply one.
 *
 * ── Why a quote is separate from placing ───────────────────────────────────
 * The customer must see what they will be charged before they commit, and
 * the same revalidation must then run again at placement — stock and prices
 * move between the two. `quoteCheckout` is read-only and holds nothing;
 * `placeOrder` repeats the work inside the order transaction. A quote is an
 * accurate statement about the present, never a promise about the future.
 */

export type CheckoutIssue = {
  variantId: string;
  sku: string | null;
  productTitle: string | null;
  reason:
    | 'withdrawn'
    | 'untracked'
    | 'out_of_stock'
    | 'insufficient_stock'
    | 'price_changed'
    | 'currency_mismatch';
  message: string;
  /** Present for stock issues. */
  available?: number;
  requested?: number;
  /** Present for a price change, in minor units. */
  previousPrice?: number;
  currentPrice?: number;
};

export type CheckoutLine = {
  variantId: string;
  productId: string;
  productTitle: string;
  productSlug: string;
  variantTitle: string | null;
  sku: string;
  options: Record<string, string>;
  imageUrl: string | null;
  quantity: number;
  unitPrice: Minor;
  lineSubtotal: Minor;
  currency: string;
};

export type CheckoutQuote = {
  cartId: string;
  lines: CheckoutLine[];
  issues: CheckoutIssue[];
  currency: string;
  subtotal: Minor;
  discountTotal: Minor;
  shippingTotal: Minor;
  taxTotal: Minor;
  grandTotal: Minor;
  /**
   * The quantity-break offer, as it stands for this bag.
   *
   * `applied` is what the bag has already earned; `nextTier` is what one
   * more unit would earn. Both are needed by the "add 1 more" prompt, and
   * both are computed from the same tiers the totals used — the prompt
   * cannot promise a saving the totals would not give.
   */
  bundle: {
    label: string;
    units: number;
    discount: Minor;
    appliedQuantity: number | null;
    nextTier: { quantity: number; unitsAway: number } | null;
  } | null;
  policy: CheckoutPolicy;
  /**
   * Delivery, when the policy is `courier`.
   *
   * Separate from `issues` because those are per-line — they each name a
   * variant — and "no courier serves this PIN code" is about the order, not
   * about any one garment in it.
   */
  delivery:
    | { priced: true; courierName: string | null; estimatedDays: string | null }
    | { priced: false; message: string };
  /**
   * The discount code the customer typed, and what happened to it.
   *
   * `null` when they typed none. A refusal is carried here rather than
   * thrown, because a bad code must not take the whole quote down with it.
   */
  coupon:
    | null
    | {
        applied: true;
        code: string;
        description: string | null;
        discount: Minor;
        freeShipping: boolean;
      }
    | { applied: false; reason: string; message: string };
  /** True only when there are lines, no issues, a priced policy and a priced delivery. */
  placeable: boolean;
};

function selectableOptions(raw: unknown): Record<string, string> {
  const options = (raw ?? {}) as Record<string, string>;
  return Object.fromEntries(
    Object.entries(options).filter(([k]) => k !== 'colorHex' && k !== 'colourHex')
  );
}

/**
 * Re-reads every cart line against the live catalogue and live stock.
 *
 * One query, joined, so visibility and availability are observed at the same
 * instant. `forUpdate` is used on the placement path so the rows cannot move
 * between validation and reservation.
 */
export async function revalidateCartLines(
  cartId: string,
  exec: Executor,
  options: { lockRows?: boolean } = {}
): Promise<{ lines: CheckoutLine[]; issues: CheckoutIssue[] }> {
  const db = exec as ReturnType<typeof getDb>;

  const cartRows = options.lockRows
    ? await db.select().from(cartItems).where(eq(cartItems.cartId, cartId)).for('update')
    : await db.select().from(cartItems).where(eq(cartItems.cartId, cartId));

  if (cartRows.length === 0) return { lines: [], issues: [] };

  const variantIds = cartRows.map((r) => r.variantId);

  const catalogRows = await db
    .select({
      variantId: productVariants.id,
      sku: productVariants.sku,
      variantTitle: productVariants.title,
      options: productVariants.options,
      price: productVariants.price,
      currency: productVariants.currency,
      isActive: productVariants.isActive,
      variantDeletedAt: productVariants.deletedAt,
      productId: products.id,
      productTitle: products.title,
      productSlug: products.slug,
      productStatus: products.status,
      productDeletedAt: products.deletedAt,
      imageUrl: sql<string | null>`(
        SELECT i.url FROM ${productImages} i
        WHERE i.product_id = ${products}.id
        ORDER BY i.is_primary DESC, i.position ASC, i.id ASC
        LIMIT 1
      )`,
      available: sql<number | null>`(
        SELECT ${availableSql} FROM ${inventory}
        WHERE ${inventory.variantId} = ${productVariants}.id
        LIMIT 1
      )`,
    })
    .from(productVariants)
    .innerJoin(products, eq(products.id, productVariants.productId))
    .where(inArray(productVariants.id, variantIds));

  const catalog = new Map(catalogRows.map((r) => [r.variantId, r]));

  const lines: CheckoutLine[] = [];
  const issues: CheckoutIssue[] = [];

  for (const row of cartRows) {
    const v = catalog.get(row.variantId);

    if (!v || v.variantDeletedAt || !v.isActive || v.productDeletedAt || v.productStatus !== 'active') {
      issues.push({
        variantId: row.variantId,
        sku: v?.sku ?? null,
        productTitle: v?.productTitle ?? null,
        reason: 'withdrawn',
        message: 'This item is no longer available.',
      });
      continue;
    }

    const available = v.available === null ? null : Number(v.available);

    if (available === null) {
      // Untracked: stock unknown. Unknown is not "yes" — it cannot be sold.
      issues.push({
        variantId: row.variantId,
        sku: v.sku,
        productTitle: v.productTitle,
        reason: 'untracked',
        message: 'This item is not currently available to order.',
      });
      continue;
    }

    if (available === 0) {
      issues.push({
        variantId: row.variantId,
        sku: v.sku,
        productTitle: v.productTitle,
        reason: 'out_of_stock',
        message: 'This item is out of stock.',
        available: 0,
        requested: row.quantity,
      });
      continue;
    }

    if (row.quantity > available) {
      issues.push({
        variantId: row.variantId,
        sku: v.sku,
        productTitle: v.productTitle,
        reason: 'insufficient_stock',
        message: `Only ${available} available.`,
        available,
        requested: row.quantity,
      });
      continue;
    }

    /*
     * A price change is reported but is NOT fatal.
     *
     * The authoritative price is `v.price`, read here; the cart's snapshot is
     * advisory and is never charged. Surfacing the change lets the UI tell
     * the customer before they commit, which is the point — silently
     * charging a different number than was displayed is the failure mode this
     * guards against, in either direction.
     */
    if (Number(v.price) !== Number(row.unitPriceSnapshot)) {
      issues.push({
        variantId: row.variantId,
        sku: v.sku,
        productTitle: v.productTitle,
        reason: 'price_changed',
        message: 'The price of this item has changed since you added it.',
        previousPrice: Number(row.unitPriceSnapshot),
        currentPrice: Number(v.price),
      });
    }

    lines.push({
      variantId: v.variantId,
      productId: v.productId,
      productTitle: v.productTitle,
      productSlug: v.productSlug,
      variantTitle: v.variantTitle,
      sku: v.sku,
      options: selectableOptions(v.options),
      imageUrl: v.imageUrl ?? null,
      quantity: row.quantity,
      unitPrice: v.price,
      lineSubtotal: multiplyByQuantity(v.price, row.quantity),
      currency: v.currency,
    });
  }

  /**
   * One currency per order.
   *
   * `computeTotals` adds `lineSubtotal`s with `add()`, which takes `Minor` —
   * a branded integer carrying no currency — so a mixed set would sum to a
   * number in no currency at all and then have shipping and tax applied to
   * it. Reported as a blocking issue rather than thrown: the quote's job is
   * to tell the customer everything that is wrong with the bag at once, and
   * `placeOrder` refuses independently.
   */
  const agreement = resolveSingleCurrency(lines.map((l) => l.currency));
  if (!agreement.ok) {
    const bag = agreement.currencies[0];
    for (const l of lines) {
      if (l.currency === bag) continue;
      issues.push({
        variantId: l.variantId,
        sku: l.sku,
        productTitle: l.productTitle,
        reason: 'currency_mismatch',
        message: `Priced in ${l.currency}; the rest of this bag is in ${bag}. Remove it to continue.`,
      });
    }
  }

  return { lines, issues };
}

export type OrderTotals = {
  subtotal: Minor;
  discountTotal: Minor;
  shippingTotal: Minor;
  taxTotal: Minor;
  grandTotal: Minor;
};

/**
 * Refuses a line set that spans currencies.
 *
 * Deliberately a throw, and deliberately separate from the quote's issue
 * list: this sits underneath `computeTotals` and `placeOrder`, the two places
 * that turn lines into a payable amount, so no caller can produce a total or
 * an `orders` row from a mixed bag by taking a different route in.
 */
export function assertOneCurrency(lines: readonly { currency: string }[]): string | null {
  const agreement = resolveSingleCurrency(lines.map((l) => l.currency));
  if (!agreement.ok) {
    throw AppError.validation(mixedCurrencyMessage(agreement.currencies));
  }
  return agreement.currency;
}

/**
 * Computes order totals from a configured policy.
 *
 * Integer minor units throughout — no floating point touches a money value.
 * Throws if the policy is unconfigured rather than substituting a zero,
 * because a zero the business never agreed to is still a made-up number.
 */
export function computeTotals(
  lines: CheckoutLine[],
  policy: CheckoutPolicy,
  /**
   * An already-validated coupon.
   *
   * Passed in rather than looked up, for the same reason the courier rate is:
   * this function is pure and synchronous, and the decision about whether a
   * code applies belongs to `coupon-service`, which can see the customer and
   * their history. Nothing here can conjure a discount — if no coupon is
   * supplied the customer pays full price.
   */
  applied?: { discount: Minor; freeShipping: boolean },
  /**
   * The quantity-break discount this bag has already earned.
   *
   * Passed in for the same reason the coupon is: this function is pure, and
   * reading the offer is a database call. It is additive with a coupon —
   * a customer who qualifies for "any 3" and also holds a code gets both,
   * because nothing in either says otherwise, and the pair is clamped to
   * the value of the goods below.
   */
  bundleDiscount: Minor = zero
): OrderTotals {
  requireConfiguredCheckout(policy);
  const bagCurrency = assertOneCurrency(lines);

  /**
   * The bag must be in the currency the policy prices in.
   *
   * `assertOneCurrency` only checks the lines agree with each other. It does
   * not check they agree with the shipping charge, because a `Minor` is a
   * bare integer with no currency attached — so a flat charge configured as
   * 9900 (₹99) was being added to a bag of dollars and producing
   * "$88.00 + $99.00 = $187.00". Twelve orders in this database are exactly
   * that, left over from before the catalogue moved to rupees.
   *
   * Refusing is the only safe answer: there is no exchange rate here, and
   * inventing one to convert the charge would be inventing a price.
   */
  if (bagCurrency !== null && bagCurrency !== policy.currency) {
    throw AppError.validation(
      `This bag is priced in ${bagCurrency}, but the store checks out in ${policy.currency}. Remove the items and add them again.`
    );
  }

  const subtotal = lines.length > 0 ? add(...lines.map((l) => l.lineSubtotal)) : zero;

  // Never more than the goods are worth. `discountFor` already clamps this,
  // and it is clamped again here because the two could drift and an order
  // with a negative subtotal is a refund nobody authorised.
  const couponDiscount = applied ? Number(applied.discount) : 0;
  const goodsDiscount = Math.min(
    couponDiscount + Number(bundleDiscount),
    Number(subtotal)
  ) as Minor;

  // `courier` means "a real courier quotes this" and must have been resolved
  // to an amount by now. Falling through to zero here would charge nothing
  // for delivery and look exactly like a configured free-shipping store —
  // the quiet failure this whole module exists to prevent.
  if (policy.shipping.mode === 'courier') {
    throw AppError.validation(
      'Delivery has not been priced for this address yet.'
    );
  }

  const quotedShipping =
    policy.shipping.mode === 'flat' ? policy.shipping.amount : zero;

  // A free-delivery code pays the carriage rather than discounting the goods,
  // so it must not reduce the taxable value of what is being sold.
  const shippingTotal = applied?.freeShipping ? zero : quotedShipping;
  const shippingDiscount = applied?.freeShipping ? quotedShipping : zero;

  // One figure on the invoice covers both kinds, because a customer reads
  // "you saved X", not "X off goods and Y off carriage".
  const discountTotal = add(goodsDiscount, shippingDiscount);

  const taxable = subtract(subtotal, goodsDiscount);
  let taxTotal: Minor = zero;

  if (policy.tax.mode === 'exclusive') {
    taxTotal = percentOf(taxable, policy.tax.bps);
  } else if (policy.tax.mode === 'inclusive') {
    // Already inside the price. Recorded for the invoice, never added again:
    //   tax = gross − gross / (1 + rate)
    const denominator = 10_000 + policy.tax.bps;
    taxTotal = (Math.round(
      (Number(taxable) * policy.tax.bps) / denominator
    ) as Minor);
  }

  const grandTotal =
    policy.tax.mode === 'inclusive'
      ? add(taxable, shippingTotal)
      : add(taxable, shippingTotal, taxTotal);

  return { subtotal, discountTotal, shippingTotal, taxTotal, grandTotal };
}

/**
 * A read-only statement of what checkout would cost right now.
 *
 * Reserves nothing and changes nothing. Returns issues rather than throwing
 * on them, so the customer sees every problem at once instead of fixing them
 * one refusal at a time.
 */
export async function quoteCheckout(
  userId: string,
  options: { addressId?: string; couponCode?: string } = {},
  exec: Executor = getDb()
): Promise<CheckoutQuote> {
  const db = exec as ReturnType<typeof getDb>;

  const [cart] = await db
    .select({ id: carts.id, currency: carts.currency })
    .from(carts)
    .where(and(eq(carts.userId, userId), eq(carts.status, 'active')))
    .limit(1);

  if (!cart) throw AppError.validation('Your bag is empty.');

  if (options.addressId) {
    // Scoped by userId inside getAddress; a foreign id is simply not found.
    const address = await getAddress(userId, options.addressId, db);
    if (!address) throw AppError.notFound('address');
  }

  const { lines, issues } = await revalidateCartLines(cart.id, db);
  const policy = await resolveCheckoutPolicy();

  // A bag spanning currencies has no subtotal to state, let alone a total.
  // `computeTotals` would throw on it — correct underneath an order, wrong
  // here, where the customer needs a quote that names the offending line
  // rather than a request that fails. So the undetermined branch is taken,
  // the issue is already on the list, and `placeable` is already false.
  const currencyAgreed = resolveSingleCurrency(lines.map((l) => l.currency)).ok;

  // Delivery is priced before totals, because under a `courier` policy the
  // shipping charge is not a constant — it is what a courier quotes for this
  // parcel to this PIN code. A failure here adds an issue and leaves the
  // quote unpriced rather than charging zero.
  const itemCount = lines.reduce((n, l) => n + l.quantity, 0);
  const delivery = await priceDelivery(
    { policy, userId, addressId: options.addressId, itemCount },
    db
  );
  const pricedPolicy = delivery.priced ? delivery.policy : policy;

  // Validated against this bag's subtotal, read-only. A refused code is a
  // message, not an error — the customer keeps their bag and their quote.
  const bagSubtotal =
    currencyAgreed && lines.length > 0 ? add(...lines.map((l) => l.lineSubtotal)) : zero;
  /**
   * The bundle is read here, not inside `computeTotals`, because that
   * function is pure — and read for every quote, because whether the bag
   * qualifies changes as lines are added and removed.
   */
  const offer = await readBundleOffer(db);
  const bundle = bundleDiscountFor(
    lines.map((l) => ({ unitPrice: l.unitPrice, quantity: l.quantity })),
    offer
  );

  const coupon = options.couponCode
    ? await validateCoupon(
        {
          code: options.couponCode,
          userId,
          subtotal: bagSubtotal,
          currency: lines[0]?.currency ?? cart.currency,
        },
        db
      )
    : null;

  const totals =
    policy.configured && currencyAgreed && delivery.priced
      ? computeTotals(
          lines,
          pricedPolicy,
          coupon?.accepted
            ? { discount: coupon.discount, freeShipping: coupon.freeShipping }
            : undefined,
          bundle.discount as Minor
        )
      : {
          subtotal:
            currencyAgreed && lines.length > 0 ? add(...lines.map((l) => l.lineSubtotal)) : zero,
          discountTotal: zero,
          // Not "zero because free" — unknown. The UI must render these as
          // undetermined, which is why `placeable` is false.
          shippingTotal: zero,
          taxTotal: zero,
          grandTotal: zero,
        };

  /**
   * What one more unit would earn.
   *
   * Read from the same tier list, so the prompt and the totals cannot
   * disagree. Null once the top tier is reached — there is nothing left to
   * promise, and an "add one more" that saves nothing is a lie.
   */
  const nextTier = (() => {
    if (!offer) return null;
    const upcoming = offer.tiers.find((t) => t.quantity > bundle.units);
    return upcoming
      ? { quantity: upcoming.quantity, unitsAway: upcoming.quantity - bundle.units }
      : null;
  })();

  const blocking = issues.filter((i) => i.reason !== 'price_changed');

  return {
    cartId: cart.id,
    lines,
    issues,
    // Safe to read from [0] only because a disagreement has already been
    // turned into a blocking issue above, which makes `placeable` false.
    currency: lines[0]?.currency ?? cart.currency,
    ...totals,
    bundle: offer
      ? {
          label: offer.label,
          units: bundle.units,
          discount: bundle.discount as Minor,
          appliedQuantity: bundle.tier?.quantity ?? null,
          nextTier,
        }
      : null,
    policy,
    placeable:
      policy.configured &&
      currencyAgreed &&
      delivery.priced &&
      lines.length > 0 &&
      blocking.length === 0,
    coupon:
      coupon === null
        ? null
        : coupon.accepted
          ? {
              applied: true as const,
              code: coupon.code,
              description: coupon.description,
              discount: coupon.discount,
              freeShipping: coupon.freeShipping,
            }
          : { applied: false as const, reason: coupon.reason, message: coupon.message },
    delivery: delivery.priced
      ? {
          priced: true as const,
          courierName: delivery.courierName,
          estimatedDays: delivery.estimatedDays,
        }
      : { priced: false as const, message: delivery.message },
  };
}

/** Serialises a quote for the wire. Money as decimal strings, never floats. */
export function serializeQuote(quote: CheckoutQuote) {
  return {
    lines: quote.lines.map((l) => ({
      variantId: l.variantId,
      productSlug: l.productSlug,
      productTitle: l.productTitle,
      sku: l.sku,
      options: l.options,
      image: l.imageUrl,
      quantity: l.quantity,
      unitPrice: toNumericString(l.unitPrice),
      lineSubtotal: toNumericString(l.lineSubtotal),
      currency: l.currency,
    })),
    issues: quote.issues,
    currency: quote.currency,
    // Withheld when the policy is unconfigured OR when delivery could not be
    // priced. Both leave `grandTotal` at zero internally, and a UI that
    // renders that renders "Total: 0.00" on a bag with goods in it.
    totals:
      quote.policy.configured && quote.delivery.priced
      ? {
          subtotal: toNumericString(quote.subtotal),
          discount: toNumericString(quote.discountTotal),
          shipping: toNumericString(quote.shippingTotal),
          tax: toNumericString(quote.taxTotal),
          grandTotal: toNumericString(quote.grandTotal),
        }
      : // Deliberately absent. A UI cannot accidentally render an
        // unconfigured total as zero if there is no number to render.
        null,
    checkoutConfigured: quote.policy.configured,
    /**
     * The quantity-break offer as it stands for this bag.
     *
     * Serialised even when totals are withheld: "you are one away from 20%
     * off" is true regardless of whether delivery has been priced yet, and
     * it is the prompt that makes the offer worth running.
     */
    bundle:
      quote.bundle === null
        ? null
        : {
            label: quote.bundle.label,
            units: quote.bundle.units,
            discount: toNumericString(quote.bundle.discount),
            appliedQuantity: quote.bundle.appliedQuantity,
            nextTier: quote.bundle.nextTier,
          },
    coupon:
      quote.coupon === null
        ? null
        : quote.coupon.applied
          ? {
              applied: true,
              code: quote.coupon.code,
              description: quote.coupon.description,
              discount: toNumericString(quote.coupon.discount),
              freeShipping: quote.coupon.freeShipping,
            }
          : { applied: false, reason: quote.coupon.reason, message: quote.coupon.message },
    /** Null when delivery priced fine; a reason when it did not. */
    deliveryUnavailable: quote.delivery.priced ? null : quote.delivery.message,
    courierName: quote.delivery.priced ? quote.delivery.courierName : null,
    estimatedDelivery: quote.delivery.priced ? quote.delivery.estimatedDays : null,
    // Whether a card can actually be charged, which is a separate question
    // from whether shipping and tax policy exist. Neither implies the other.
    paymentsConfigured: isRazorpayConfigured(),
    configurationMissing: quote.policy.configured ? [] : quote.policy.missing,
    placeable: quote.placeable,
  };
}


/* ------------------------------------------------------------------ *
 *  Placement
 * ------------------------------------------------------------------ */

/**
 * The single entry point for creating an order.
 *
 * Owns the transaction and the idempotency record so that BOTH commit with
 * the order. `placeOrder` is the inner operation and takes the transaction;
 * it is never called outside one.
 *
 * ── Why idempotency is transactional here ─────────────────────────────────
 * The lease-based `withIdempotency` runs the command between two separate
 * transactions. If the order committed and the "completed" update was lost,
 * a retry after the lease aged out would place a SECOND order and take a
 * second reservation. `withTransactionalIdempotency` writes the record in the
 * same transaction as the order, so a retry either replays the first order or
 * finds nothing at all — it cannot produce a duplicate.
 *
 * The key is bound to the customer, so one shopper's key can never replay
 * another's order.
 */
export async function checkout(
  userId: string,
  input: {
    addressId: string;
    email?: string | null;
    phone?: string | null;
    acknowledgedPrices?: Record<string, number>;
    couponCode?: string;
  },
  operationKey: string
): Promise<{ order: PlacedOrder; replayed: boolean }> {
  // Delivery is priced here, before the transaction opens. Two reasons: an
  // HTTP call to the courier must not run with a cart row locked, and the
  // amount charged has to be one the courier actually quoted for this
  // address — not a constant, and never a figure from the request.
  const basePolicy = await resolveCheckoutPolicy();
  let pricedPolicy = basePolicy;

  if (basePolicy.shipping.mode === 'courier') {
    const db = getDb();
    const quoted = await quoteCheckout(userId, { addressId: input.addressId });
    const pricing = await priceDelivery(
      {
        policy: basePolicy,
        userId,
        addressId: input.addressId,
        itemCount: quoted.lines.reduce((n, l) => n + l.quantity, 0),
      },
      db
    );
    if (!pricing.priced) {
      // Refusing is the only honest option: an unpriced delivery that goes
      // ahead is a parcel the business pays to send.
      throw AppError.validation(pricing.message);
    }
    pricedPolicy = pricing.policy;
  }

  const outcome = await withTransaction(
    async (tx) =>
      withTransactionalIdempotency(
        {
          scope: CHECKOUT_SCOPE,
          key: deriveOperationKey({ kind: 'user', userId }, operationKey),
          userId,
          payload: {
            addressId: input.addressId,
            acknowledgedPrices: input.acknowledgedPrices ?? null,
            // Part of the key's payload so that retrying the same operation
            // with a different code is treated as a different request rather
            // than replaying the first order's total back at the customer.
            couponCode: input.couponCode ?? null,
          },
        },
        tx,
        () => placeOrder({ userId, ...input, pricedPolicy }, tx)
      ),
    { name: 'orders.checkout' }
  );

  return { order: outcome.value, replayed: outcome.status === 'replayed' };
}


