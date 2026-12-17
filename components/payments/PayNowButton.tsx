'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2, Lock, ShieldCheck } from 'lucide-react';
import { ApiError, api } from '@/lib/api';
import { money } from '@/lib/format';

/**
 * Pays for an order with Razorpay Checkout.
 *
 * ── The one thing to understand about this component ────────────────────────
 * It cannot mark the order paid, and nothing it reports is taken on trust.
 * Razorpay hands the browser a signed success callback; we forward that to
 * `/payments/razorpay/verify`, which checks the HMAC and records the payment
 * id — and stops there. The order becomes paid when Razorpay's server posts
 * the `payment.captured` webhook to our server.
 *
 * So after Checkout closes successfully the honest state is "confirming",
 * not "paid", and this polls the order until the webhook lands. If it does
 * not land within the window, the customer is told their payment went through
 * and confirmation is following — which is true — rather than being shown a
 * success screen for an order our own database still calls unpaid.
 */

type Intent = {
  provider: string;
  providerOrderId: string;
  keyId: string;
  amountMinor: number;
  currency: string;
  orderNumber: string;
};

type RazorpaySuccess = {
  razorpay_order_id: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
};

type RazorpayInstance = {
  open: () => void;
  on: (event: string, handler: (payload: { error?: { description?: string } }) => void) => void;
};

declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => RazorpayInstance;
  }
}

const SCRIPT_SRC = 'https://checkout.razorpay.com/v1/checkout.js';

/** Loads Checkout once per page, and resolves immediately if it is already there. */
function loadRazorpay(): Promise<void> {
  if (typeof window === 'undefined') return Promise.reject(new Error('no window'));
  if (window.Razorpay) return Promise.resolve();

  return new Promise((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(`script[src="${SCRIPT_SRC}"]`);
    const script = existing ?? document.createElement('script');

    script.addEventListener('load', () => resolve(), { once: true });
    script.addEventListener(
      'error',
      () => reject(new Error('Could not load the payment window.')),
      { once: true }
    );

    if (!existing) {
      script.src = SCRIPT_SRC;
      script.async = true;
      document.body.appendChild(script);
    }
  });
}

type Phase = 'idle' | 'opening' | 'confirming' | 'confirmed' | 'pending-confirmation';

export default function PayNowButton({
  orderNumber,
  amountMinor,
  currency,
  prefill,
  autoOpen = false,
  onConfirmed,
}: {
  orderNumber: string;
  amountMinor: number;
  currency: string;
  prefill?: { name?: string | null; phone?: string | null; email?: string | null };
  /** Opens Checkout as soon as the component mounts — used straight after placing. */
  autoOpen?: boolean;
  onConfirmed?: () => void;
}) {
  const [phase, setPhase] = useState<Phase>('idle');
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  /**
   * Waits for the webhook, which is a different request on a different
   * connection and arrives when it arrives. Eight tries over roughly twenty
   * seconds covers the ordinary case; past that the page says so plainly
   * rather than pretending either way.
   */
  const awaitConfirmation = useCallback(async () => {
    for (let attempt = 0; attempt < 8; attempt += 1) {
      await new Promise((r) => setTimeout(r, attempt === 0 ? 1200 : 2500));
      if (!alive.current) return;
      try {
        const res = await api.get<{ order: { paymentStatus: string } }>(
          `/account/orders/${encodeURIComponent(orderNumber)}`
        );
        if (res.order.paymentStatus === 'paid') {
          if (!alive.current) return;
          setPhase('confirmed');
          onConfirmed?.();
          return;
        }
      } catch {
        // A failed poll is not a failed payment. Keep waiting.
      }
    }
    if (alive.current) setPhase('pending-confirmation');
  }, [orderNumber, onConfirmed]);

  const pay = useCallback(async () => {
    setError(null);
    setPhase('opening');

    let intent: Intent;
    try {
      await loadRazorpay();
      intent = await api.post<Intent>('/payments/razorpay/intent', { orderNumber });
    } catch (e) {
      setPhase('idle');
      setError(
        e instanceof ApiError ? e.message : 'Could not start the payment. Please try again.'
      );
      return;
    }

    if (!window.Razorpay) {
      setPhase('idle');
      setError('Could not load the payment window.');
      return;
    }

    const checkout = new window.Razorpay({
      key: intent.keyId,
      order_id: intent.providerOrderId,
      // Shown by Razorpay only. The amount actually charged is the one
      // attached to the order at the provider, which came from our database.
      amount: intent.amountMinor,
      currency: intent.currency,
      name: 'ATLASCO',
      description: `Order ${intent.orderNumber}`,
      prefill: {
        name: prefill?.name ?? undefined,
        contact: prefill?.phone ?? undefined,
        email: prefill?.email ?? undefined,
      },
      theme: { color: '#E10600' },
      // Which methods appear, and in what order.
      //
      // Razorpay shows whatever the *account* has enabled; this only decides
      // the running order and which UPI flows are offered. So this block
      // cannot turn on a method the dashboard has switched off — see
      // /admin/settings for the list that has to be enabled there.
      //
      // UPI leads because the store prices in rupees and UPI is how most
      // Indian customers pay. All three flows are offered rather than just
      // the default collect request: `qr` puts a scannable code on desktop,
      // `intent` hands off to a payment app on a phone, and `collect` takes
      // a UPI ID typed by hand. Listing the apps surfaces Google Pay,
      // PhonePe and Paytm as buttons instead of burying them behind "other".
      config: {
        display: {
          blocks: {
            upi: {
              name: 'Pay by UPI',
              instruments: [
                { method: 'upi', flows: ['qr', 'intent', 'collect'],
                  apps: ['google_pay', 'phonepe', 'paytm'] },
              ],
            },
            cards: {
              name: 'Cards',
              instruments: [{ method: 'card' }],
            },
          },
          // Our two blocks first, then Razorpay's defaults — which is what
          // carries netbanking, wallets, EMI and pay-later without us having
          // to name every bank and provider and keep that list current.
          sequence: ['block.upi', 'block.cards'],
          preferences: { show_default_blocks: true },
        },
      },
      // A declined card or a UPI request that timed out is usually fixable by
      // trying another method, so let them retry inside the same window
      // rather than dropping them back to a placed-but-unpaid order.
      retry: { enabled: true, max_count: 3 },
      modal: {
        ondismiss: () => {
          // Closing the window is not a failure — the order is still placed
          // and the stock still reserved. Return to the idle state so they
          // can try again.
          if (alive.current) setPhase('idle');
        },
      },
      handler: async (response: RazorpaySuccess) => {
        if (alive.current) setPhase('confirming');
        try {
          await api.post('/payments/razorpay/verify', {
            orderNumber,
            razorpayOrderId: response.razorpay_order_id,
            razorpayPaymentId: response.razorpay_payment_id,
            razorpaySignature: response.razorpay_signature,
          });
        } catch {
          // The callback could not be verified or recorded. The webhook is
          // still the authority, so keep waiting rather than declaring a
          // failure the customer's bank may disagree with.
        }
        await awaitConfirmation();
      },
    });

    checkout.on('payment.failed', (payload) => {
      if (!alive.current) return;
      setPhase('idle');
      setError(payload.error?.description ?? 'The payment did not go through.');
    });

    checkout.open();
  }, [orderNumber, prefill, awaitConfirmation]);

  useEffect(() => {
    if (autoOpen && !started.current) {
      started.current = true;
      void pay();
    }
  }, [autoOpen, pay]);

  if (phase === 'confirmed') {
    return (
      <p className="flex items-center justify-center gap-2 border border-line bg-surface px-4 py-3.5 font-sans text-[13px] text-ink">
        <ShieldCheck size={16} className="text-ink-bright" />
        Payment confirmed.
      </p>
    );
  }

  if (phase === 'confirming') {
    return (
      <p className="flex items-center justify-center gap-2 border border-line bg-surface px-4 py-3.5 font-sans text-[13px] text-ink">
        <Loader2 size={16} className="animate-spin" />
        Confirming your payment…
      </p>
    );
  }

  if (phase === 'pending-confirmation') {
    return (
      <div className="border border-line bg-surface p-4">
        <p className="font-sans text-[13px] text-ink">
          Your payment went through and we are waiting on confirmation from the bank.
          This order updates on its own — there is nothing more to do.
        </p>
        <p className="mt-2 font-sans text-[12px] text-ink-faint">
          Do not pay again. If it has not updated in a few minutes, contact us with
          order {orderNumber}.
        </p>
      </div>
    );
  }

  return (
    <div>
      <button
        type="button"
        onClick={() => void pay()}
        disabled={phase === 'opening'}
        className="btn-red h-14 w-full"
      >
        {phase === 'opening' ? 'Opening…' : `Pay ${money(amountMinor / 100, currency)}`}
      </button>
      <p className="mt-3 flex items-center justify-center gap-1.5 text-center font-sans text-[11.5px] text-ink-faint">
        <Lock size={12} /> Card details are entered with Razorpay, never on this site.
      </p>
      {error && (
        <p className="mt-3 font-sans text-[12.5px] text-red" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
