'use client';

import { useCallback, useEffect, useState } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AlertTriangle, Check, Lock, Plus, Tag } from 'lucide-react';
import { ApiError, api, operationKey } from '@/lib/api';
import { money } from '@/lib/format';
import { useCart } from '@/components/cart/CartProvider';
import { useToast } from '@/lib/toast';
import AddressForm from '@/components/checkout/AddressForm';
import { checkoutBlocker } from '@/lib/checkout-blocker';

/**
 * Checkout.
 *
 * This page is a thin client over `/api/v1/checkout/{quote,place}`. It
 * computes nothing: shipping, tax and the grand total all come from the quote,
 * and if the server says checkout is not configured, the page says so and
 * stops.
 *
 * That last part is the whole point. The checkout this replaced was the
 * original localStorage demo — it applied an invented 8% tax, invented three
 * shipping tiers, posted a card number to a simulated gateway that always
 * approved, wrote no order to the database, and redirected to a route that
 * did not exist. A customer reached a 404 with their bag still full.
 */

type Quote = {
  lines: {
    variantId: string;
    productSlug: string;
    productTitle: string;
    sku: string;
    options: Record<string, string>;
    image: string | null;
    quantity: number;
    unitPrice: string;
    lineSubtotal: string;
    currency: string;
  }[];
  issues: { message: string }[] | string[];
  currency: string;
  totals: {
    subtotal: string;
    discount: string;
    shipping: string;
    tax: string;
    grandTotal: string;
  } | null;
  checkoutConfigured: boolean;
  paymentsConfigured: boolean;
  coupon:
    | null
    | { applied: true; code: string; description: string | null; discount: string; freeShipping: boolean }
    | { applied: false; reason: string; message: string };
  /** Set when the courier could not price this delivery. */
  deliveryUnavailable?: string | null;
  courierName?: string | null;
  estimatedDelivery?: string | null;
  configurationMissing: string[];
  placeable?: boolean;
};

type Address = {
  id: string;
  fullName: string;
  phone: string;
  line1: string;
  line2: string | null;
  city: string;
  state: string;
  postalCode: string;
  countryCode: string;
  isDefault: boolean;
};

export default function CheckoutPage() {
  const router = useRouter();
  const { cart, refresh } = useCart();
  const { toast } = useToast();

  const [quote, setQuote] = useState<Quote | null>(null);
  const [addresses, setAddresses] = useState<Address[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [placing, setPlacing] = useState(false);
  const [authed, setAuthed] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The code the customer has typed but not yet submitted. */
  const [codeDraft, setCodeDraft] = useState('');
  /** The code currently applied to the quote. Empty means none. */
  const [appliedCode, setAppliedCode] = useState('');
  const [checkingCode, setCheckingCode] = useState(false);

  const load = useCallback(async (code = '') => {
    try {
      const session = await api.get<{ authenticated: boolean }>('/auth/session');
      setAuthed(session.authenticated);
      if (!session.authenticated) return;

      // The code rides on the quote rather than having an endpoint of its
      // own: whether it applies depends on the bag, so asking separately
      // would answer about a bag that might already have changed.
      const query = code ? `?couponCode=${encodeURIComponent(code)}` : '';
      const [q, a] = await Promise.all([
        api.get<Quote>(`/checkout/quote${query}`),
        api.get<{ addresses: Address[] }>('/account/addresses'),
      ]);
      setQuote(q);
      setAddresses(a.addresses);
      setSelected((prev) => prev ?? a.addresses.find((x) => x.isDefault)?.id ?? a.addresses[0]?.id ?? null);
      /*
       * A customer with no saved address has exactly one thing to do here,
       * and it was hidden behind a button.
       *
       * Nothing on this page works until an address exists — Place order is
       * disabled without one — so leaving the form collapsed meant the only
       * route forward was a dashed outline the customer had to notice and
       * decide to press. First-time buyers reached a checkout where the
       * button was dead and the step that would revive it was folded away.
       */
      if (a.addresses.length === 0) setAdding(true);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not load checkout.');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function place() {
    if (!selected) {
      toast('Choose a delivery address first.', 'error');
      return;
    }
    setPlacing(true);
    try {
      const order = await api.post<{ orderNumber: string }>('/checkout/place', {
        addressId: selected,
        ...(appliedCode ? { couponCode: appliedCode } : {}),
        // Binds the attempt to this submission: a double-click or a retry on a
        // flaky connection yields one order, not two.
        operationKey: operationKey('checkout'),
      });
      await refresh();
      // Payment happens on the order page, not here: the order exists by
      // then, so a customer who closes the Razorpay window — or reloads, or
      // comes back tomorrow — lands somewhere that can still take the money.
      // `pay=1` just means "open it for me now" and is safe to lose.
      router.push(
        `/account/orders/${order.orderNumber}?placed=1${quote?.paymentsConfigured ? '&pay=1' : ''}`
      );
    } catch (e) {
      const message = e instanceof ApiError ? e.message : 'Could not place the order.';
      toast(message, 'error');
      // Prices or stock may have moved underneath us; re-quote so the page
      // reflects whatever the server just refused on.
      void load(appliedCode);
    } finally {
      setPlacing(false);
    }
  }

  /* ---------------------------------------------------------------- */

  if (authed === false) {
    return (
      <Shell title="Sign in to check out">
        <p className="max-w-sm font-sans text-[14px] text-ink-dim">
          Your bag is saved. Sign in with your mobile number and it will be waiting.
        </p>
        <Link href="/login?next=/checkout" className="btn-primary mt-7">
          Sign in
        </Link>
      </Shell>
    );
  }

  if (error) {
    return (
      <Shell title="Checkout is unavailable">
        <p className="max-w-md font-sans text-[14px] text-ink-dim">{error}</p>
        <button type="button" onClick={() => void load()} className="btn-ghost mt-7">
          Try again
        </button>
      </Shell>
    );
  }

  if (authed === null || !quote) {
    return (
      <div className="shell py-20">
        <div className="h-9 w-56 animate-pulse bg-surface-2" />
        <div className="mt-10 h-64 animate-pulse bg-surface-2" />
      </div>
    );
  }

  if (quote.lines.length === 0) {
    return (
      <Shell title="Your bag is empty">
        <p className="max-w-sm font-sans text-[14px] text-ink-dim">
          There is nothing to check out.
        </p>
        <Link href="/shop" className="btn-primary mt-7">
          Shop everything
        </Link>
      </Shell>
    );
  }

  /**
   * The store refuses to price an order until shipping and tax policy are set.
   * This is the honest surface of that refusal — it names what is missing
   * instead of substituting a plausible number.
   */
  if (!quote.checkoutConfigured) {
    return (
      <>
        <CheckoutHeader />
        <div className="shell max-w-2xl py-12">
          <div className="border border-red/50 bg-red/[0.07] p-7">
            <div className="flex items-start gap-3">
              <AlertTriangle size={20} className="mt-0.5 shrink-0 text-red" />
              <div>
                <h2 className="font-display text-[20px] font-bold uppercase text-ink-bright">
                  Checkout is not open yet
                </h2>
                <p className="mt-2.5 font-sans text-[14px] leading-relaxed text-ink">
                  The store cannot price an order until shipping and tax are configured.
                  Rather than charge an amount nobody has agreed to, it stops here.
                </p>
              </div>
            </div>

            {quote.configurationMissing.length > 0 && (
              <ul className="mt-5 space-y-2 border-t border-red/30 pt-5">
                {quote.configurationMissing.map((m) => (
                  <li key={m} className="font-sans text-[13px] leading-relaxed text-ink-dim">
                    — {m}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="mt-8">
            <h3 className="font-display text-[16px] font-bold uppercase text-ink-bright">
              Your bag is safe
            </h3>
            <p className="mt-2 font-sans text-[13.5px] text-ink-dim">
              Nothing has been charged and nothing has been lost.{' '}
              {money(Number(cart.subtotal), cart.currency)} of goods are held in your bag.
            </p>
            <div className="mt-5 flex gap-2.5">
              <Link href="/cart" className="btn-ghost btn-sm">
                View bag
              </Link>
              <Link href="/shop" className="btn-primary btn-sm">
                Keep shopping
              </Link>
            </div>
          </div>
        </div>
      </>
    );
  }

  const issues = (quote.issues ?? []).map((i) => (typeof i === 'string' ? i : i.message));

  /**
   * Why Place order is off, or null when it is not. See
   * `lib/checkout-blocker` for what this used to get wrong.
   */
  const blocker = checkoutBlocker({
    selectedAddressId: selected,
    addressCount: addresses?.length ?? 0,
    placeable: quote.placeable,
    issueCount: issues.length,
    deliveryUnavailable: quote.deliveryUnavailable,
  });

  return (
    <>
      <CheckoutHeader />

      <div className="shell grid gap-10 py-10 lg:grid-cols-[1fr_380px] lg:gap-14 lg:py-14">
        <div>
          {issues.length > 0 && (
            <div className="mb-8 border border-red/50 bg-red/[0.07] p-5">
              <p className="font-display text-[15px] font-bold uppercase text-red">
                Fix these before continuing
              </p>
              <ul className="mt-3 space-y-1.5">
                {issues.map((m) => (
                  <li key={m} className="font-sans text-[13px] text-ink">
                    — {m}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <section className="reveal-left">
            <h2 className="font-display text-[20px] font-bold uppercase text-ink-bright">
              Deliver to
            </h2>

            {addresses && addresses.length > 0 && (
              <div className="mt-5 space-y-2.5">
                {addresses.map((a) => (
                  <button
                    key={a.id}
                    type="button"
                    onClick={() => setSelected(a.id)}
                    aria-pressed={selected === a.id}
                    className={[
                      'flex w-full items-start gap-3.5 border p-4 text-left transition-colors',
                      selected === a.id
                        ? 'border-white bg-surface'
                        : 'border-line bg-surface hover:border-line-bright',
                    ].join(' ')}
                  >
                    <span
                      className={[
                        'mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border',
                        selected === a.id ? 'border-white bg-white' : 'border-line-bright',
                      ].join(' ')}
                    >
                      {selected === a.id && <Check size={12} strokeWidth={3} className="text-black" />}
                    </span>
                    <span className="min-w-0">
                      <span className="block font-display text-[15px] font-bold uppercase text-ink-bright">
                        {a.fullName}
                        {/* A real space, not just the margin — without it a
                            screen reader announces "Test CustomerDefault". */}
                        {a.isDefault && (
                          <>
                            {' '}
                            <span className="ml-1 font-sans text-[10.5px] font-normal uppercase tracking-label text-ink-faint">
                              Default
                            </span>
                          </>
                        )}
                      </span>
                      <span className="mt-1 block font-sans text-[13px] leading-relaxed text-ink-dim">
                        {[a.line1, a.line2, a.city, a.state, a.postalCode].filter(Boolean).join(', ')}
                        <br />
                        {a.phone}
                      </span>
                    </span>
                  </button>
                ))}
              </div>
            )}

            {adding ? (
              <div className="mt-4 border border-line bg-surface p-5">
                <AddressForm
                  onCancel={() => setAdding(false)}
                  onSaved={async (id) => {
                    setAdding(false);
                    await load();
                    setSelected(id);
                  }}
                />
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setAdding(true)}
                className="mt-4 flex w-full items-center justify-center gap-2 border border-dashed border-line-bright py-4 font-display text-[14px] font-bold uppercase tracking-[0.04em] text-ink-dim transition-colors hover:border-white hover:text-ink-bright"
              >
                <Plus size={16} strokeWidth={2.25} />
                Add a new address
              </button>
            )}
          </section>

          <section className="reveal-left mt-10">
            <h2 className="font-display text-[20px] font-bold uppercase text-ink-bright">
              Payment
            </h2>
            <div className="mt-4 card p-5">
              <div className="flex items-start gap-3">
                <Lock size={17} className="mt-0.5 shrink-0 text-ink-dim" />
                <div>
                  <p className="font-sans text-[13.5px] leading-relaxed text-ink">
                    {quote.paymentsConfigured
                      ? 'Your order is placed first and stock is reserved, then the Razorpay window opens to take payment. No card details are entered on this site.'
                      : 'Your order is placed first and held unpaid while stock is reserved. Payment is collected separately — no card details are taken on this page.'}
                  </p>
                  {/* Honest either way: when no provider is connected there is
                      no card form here and no simulated approval. */}
                  <p className="mt-2.5 font-sans text-[12.5px] text-ink-faint">
                    {quote.paymentsConfigured
                      ? 'Closing the payment window does not lose the order — you can pay from your order page at any time while the reservation lasts.'
                      : 'A payment provider is not connected yet, so an order placed now stays in awaiting payment until it is.'}
                  </p>
                </div>
              </div>
            </div>

            {/* The methods the shopper will actually be offered.
                Conditional on the provider being connected, because listing
                payment methods on a store that cannot take payment is a
                promise it cannot keep. Which of these appear is decided by
                Razorpay from the order's currency and the account's enabled
                methods — this is the shortlist, not a guarantee. */}
            {quote.paymentsConfigured && (
              <div className="mt-4 flex flex-wrap items-center gap-2">
                {['UPI & QR', 'Cards', 'Netbanking', 'Wallets'].map((m) => (
                  <span
                    key={m}
                    className="rounded-pill border border-line bg-surface-2 px-3 py-1.5 font-sans text-[12px] text-ink-dim"
                  >
                    {m}
                  </span>
                ))}
              </div>
            )}

            {/* What happens after the button, in order. The left column used
                to end here with a half-page of empty black below it. */}
            <ol className="mt-8 space-y-5 border-t border-line-soft pt-7">
              {[
                ['Order placed', 'Stock is reserved for you straight away.'],
                ['Payment', 'The Razorpay window opens. Card details never touch this site.'],
                ['Confirmed', 'Paid only once Razorpay confirms it to us directly.'],
                ['On its way', 'You get a tracking link when it is dispatched.'],
              ].map(([title, detail], i) => (
                <li key={title} className="flex gap-4">
                  <span
                    aria-hidden
                    className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-pill border border-line bg-surface-2 font-display text-[11px] font-bold tabular-nums text-ink-dim"
                  >
                    {i + 1}
                  </span>
                  <span className="min-w-0">
                    <span className="block font-display text-[13px] font-bold uppercase tracking-[0.05em] text-ink-bright">
                      {title}
                    </span>
                    <span className="block font-sans text-[12.5px] leading-snug text-ink-dim">
                      {detail}
                    </span>
                  </span>
                </li>
              ))}
            </ol>
          </section>
        </div>

        <aside className="reveal-right lg:sticky lg:top-28 lg:self-start">
          <div className="panel overflow-hidden">
            <div className="border-b border-line p-5">
              <h2 className="font-display text-[17px] font-bold uppercase text-ink-bright">
                Your order
              </h2>
            </div>

            <ul className="divide-y divide-line-soft px-5">
              {quote.lines.map((l) => (
                <li key={l.variantId} className="flex gap-3.5 py-4">
                  <div className="relative aspect-[3/4] w-14 shrink-0 overflow-hidden bg-surface-2">
                    {l.image && (
                      <Image src={l.image} alt="" fill sizes="56px" className="object-cover" />
                    )}
                    <span className="absolute -right-1.5 -top-1.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-white px-1 font-display text-[11px] font-bold text-black">
                      {l.quantity}
                    </span>
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-sans text-[13px] font-medium text-ink-bright">
                      {l.productTitle}
                    </p>
                    <p className="truncate font-sans text-[11.5px] text-ink-dim">
                      {Object.values(l.options).join(' · ') || l.sku}
                    </p>
                  </div>
                  <span className="font-display text-[14px] font-bold text-ink-bright">
                    {money(Number(l.lineSubtotal), l.currency)}
                  </span>
                </li>
              ))}
            </ul>

            <div className="border-t border-line p-5">
              {quote.coupon?.applied ? (
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="flex items-center gap-2 font-display text-[13px] font-bold uppercase tracking-[0.1em] text-red">
                      <Tag size={14} /> {quote.coupon.code} applied
                    </p>
                    {quote.coupon.description && (
                      <p className="mt-1 font-sans text-[12px] text-ink-dim">
                        {quote.coupon.description}
                      </p>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setAppliedCode('');
                      setCodeDraft('');
                      void load('');
                    }}
                    className="shrink-0 font-sans text-[12px] text-ink-dim underline-offset-4 hover:text-ink-bright hover:underline"
                  >
                    Remove
                  </button>
                </div>
              ) : (
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    const code = codeDraft.trim();
                    if (!code) return;
                    setCheckingCode(true);
                    // `load` re-quotes with the code; the server decides
                    // whether it applies, and the quote comes back carrying
                    // either the discount or the reason it was refused.
                    await load(code);
                    setAppliedCode(code);
                    setCheckingCode(false);
                  }}
                >
                  <label
                    htmlFor="coupon"
                    className="font-sans text-[11px] uppercase tracking-label text-ink-dim"
                  >
                    Discount code
                  </label>
                  <div className="mt-2 flex gap-2">
                    <input
                      id="coupon"
                      value={codeDraft}
                      onChange={(e) => setCodeDraft(e.target.value.toUpperCase())}
                      placeholder="ENTER CODE"
                      autoCapitalize="characters"
                      spellCheck={false}
                      className="min-w-0 flex-1 border border-line bg-surface-2 px-3 py-2.5 font-display text-[13px] uppercase tracking-[0.12em] text-ink-bright outline-none placeholder:text-ink-faint focus:border-red"
                    />
                    <button
                      type="submit"
                      disabled={checkingCode || !codeDraft.trim()}
                      className="btn-secondary btn-sm shrink-0"
                    >
                      {checkingCode ? 'Checking…' : 'Apply'}
                    </button>
                  </div>
                  {quote.coupon && !quote.coupon.applied && (
                    // Names the rule that failed, so a customer whose bag is
                    // merely too small knows to add to it rather than
                    // concluding the code is fake.
                    <p className="mt-2.5 font-sans text-[12.5px] text-red" role="alert">
                      {quote.coupon.message}
                    </p>
                  )}
                </form>
              )}
            </div>

            {quote.totals && (
              <div className="space-y-2.5 border-t border-line p-5">
                <Row label="Subtotal" value={money(Number(quote.totals.subtotal), quote.currency)} />
                {Number(quote.totals.discount) > 0 && (
                  <Row
                    label={
                      quote.coupon?.applied ? `Discount · ${quote.coupon.code}` : 'Discount'
                    }
                    value={`−${money(Number(quote.totals.discount), quote.currency)}`}
                    accent
                  />
                )}
                <Row
                  label={quote.courierName ? `Delivery · ${quote.courierName}` : 'Shipping'}
                  value={
                    quote.coupon?.applied && quote.coupon.freeShipping
                      ? 'Free'
                      : money(Number(quote.totals.shipping), quote.currency)
                  }
                  accent={Boolean(quote.coupon?.applied && quote.coupon.freeShipping)}
                />
                <Row label="Tax" value={money(Number(quote.totals.tax), quote.currency)} />
                <div className="flex items-baseline justify-between border-t border-line pt-3.5">
                  <span className="font-display text-[15px] font-bold uppercase tracking-[0.04em] text-ink-bright">
                    Total
                  </span>
                  <span className="font-display text-[26px] font-bold text-ink-bright">
                    {money(Number(quote.totals.grandTotal), quote.currency)}
                  </span>
                </div>
              </div>
            )}

            {quote.deliveryUnavailable && (
              <div className="border-t border-line bg-surface-2 p-5">
                <p className="flex items-start gap-2.5 font-sans text-[13px] leading-relaxed text-ink">
                  <AlertTriangle size={16} className="mt-0.5 shrink-0 text-red" />
                  {quote.deliveryUnavailable}
                </p>
              </div>
            )}

            <div className="border-t border-line p-5">
              <button
                type="button"
                onClick={place}
                disabled={placing || blocker !== null}
                className="btn-red h-14 w-full"
              >
                {placing ? 'Placing…' : 'Place order'}
              </button>
              <p
                className={[
                  'mt-3 text-center font-sans text-[11.5px]',
                  blocker ? 'text-red' : 'text-ink-faint',
                ].join(' ')}
              >
                {blocker ?? 'Stock is reserved for you as soon as the order is placed.'}
              </p>
            </div>
          </div>
        </aside>
      </div>
    </>
  );
}

function CheckoutHeader() {
  return (
    <header className="border-b border-line bg-black">
      <div className="shell py-10 lg:py-12">
        <p className="eyebrow mb-3">Secure checkout</p>
        <h1 className="font-display text-d-sm font-bold uppercase text-ink-bright sm:text-d-lg">
          Checkout
        </h1>
      </div>
    </header>
  );
}

function Shell({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <>
      <CheckoutHeader />
      <div className="shell flex min-h-[40vh] flex-col items-center justify-center py-16 text-center">
        <h2 className="font-display text-[24px] font-bold uppercase text-ink-bright">{title}</h2>
        {children}
      </div>
    </>
  );
}

function Row({
  label,
  value,
  accent = false,
}: {
  label: string;
  value: string;
  /** Money coming off the bill. Red is reserved for price action, and this is it. */
  accent?: boolean;
}) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <span className={`font-sans text-[13px] ${accent ? 'text-red' : 'text-ink-dim'}`}>
        {label}
      </span>
      <span
        className={`font-display text-[15px] font-bold ${accent ? 'text-red' : 'text-ink-bright'}`}
      >
        {value}
      </span>
    </div>
  );
}
