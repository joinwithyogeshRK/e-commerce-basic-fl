import { Check, Clock, CreditCard, PackageCheck, Truck, Home, XCircle } from 'lucide-react';

/**
 * Where this order has got to.
 *
 * ── Why these five steps and not the seven the database has ────────────────
 * `order_status` carries eight values, but two of them — cancelled and
 * returned — are not points on a journey; they are the journey stopping. A
 * ladder that tried to include them would have to draw a branch, and a
 * branch on a progress bar reads as "something else might still happen".
 * So they get their own treatment below, and the ladder shows only the
 * route an order actually travels.
 *
 * `partially_shipped` shares the Dispatched step. From the customer's side
 * it means the same thing — some of it is moving — and the difference is
 * said in words on the step rather than by inventing a sixth dot.
 *
 * ── Why every timestamp comes from history ─────────────────────────────────
 * A step shows a time only when `order_status_history` recorded that
 * transition. Nothing is inferred from the current status: an order sitting
 * at "shipped" does not let us claim when it was confirmed unless the row
 * says so. A step with no recorded time shows the step and no time, which
 * is the honest version of "this happened, we did not log when".
 *
 * ── Why an unpaid order shows no progress at all ───────────────────────────
 * Because it has made none. The order row exists and stock is held for it,
 * but nothing is committed until the payment is verified — and the database
 * enforces that: `ADMIN_ORDER_TRANSITIONS` lets a pending order go only to
 * cancelled, so no member of staff can pack or ship one.
 *
 * An earlier version drew the first step as a filled tick labelled "Placed
 * — we have your order", which read as success and quite reasonably had
 * someone ask how an order could be placed without paying. The step is now
 * an open amber ring with a clock, and says what is actually outstanding.
 *
 * ── What is deliberately missing ───────────────────────────────────────────
 * "Out for delivery". It is a courier scan, not one of our statuses, and it
 * arrives through the Shiprocket webhook — which is not connected yet. When
 * it is, that scan becomes a sixth step. Until then there is nothing to
 * show, and inventing it would mean telling someone their parcel is on a van
 * on no evidence at all.
 */

type Step = {
  key: string;
  label: string;
  /** What it means, in the customer's words. */
  blurb: string;
  icon: typeof Check;
  /** Statuses that land on this step. */
  matches: string[];
};

const STEPS: Step[] = [
  {
    key: 'placed',
    label: 'Placed',
    blurb: 'We have your order',
    icon: Check,
    matches: ['pending'],
  },
  {
    key: 'confirmed',
    label: 'Confirmed',
    blurb: 'Payment received',
    icon: CreditCard,
    matches: ['confirmed'],
  },
  {
    key: 'processing',
    label: 'Packed',
    blurb: 'Being prepared',
    icon: PackageCheck,
    matches: ['processing'],
  },
  {
    key: 'shipped',
    label: 'Dispatched',
    blurb: 'On its way',
    icon: Truck,
    matches: ['shipped', 'partially_shipped'],
  },
  {
    key: 'delivered',
    label: 'Delivered',
    blurb: 'Handed over',
    icon: Home,
    matches: ['delivered'],
  },
];

const stepIndexFor = (status: string) =>
  STEPS.findIndex((s) => s.matches.includes(status));

const when = (iso: string) =>
  new Date(iso).toLocaleString('en-IN', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });

export default function OrderProgress({
  status,
  paymentStatus,
  history,
}: {
  status: string;
  paymentStatus: string;
  history: { toStatus: string; at: string }[];
}) {
  /* An order that stopped. No ladder — a progress bar implies progress. */
  if (status === 'cancelled' || status === 'returned') {
    const ended = history.find((h) => h.toStatus === status);
    return (
      <section className="panel flex items-start gap-3.5 px-6 py-5">
        <XCircle size={20} className="mt-0.5 shrink-0 text-ink-faint" aria-hidden />
        <div>
          <p className="font-display text-[17px] font-bold uppercase tracking-tight text-ink-bright">
            {status === 'cancelled' ? 'Order cancelled' : 'Order returned'}
          </p>
          <p className="mt-1 font-sans text-[13.5px] text-ink-dim">
            {status === 'cancelled'
              ? 'This order was cancelled and will not be delivered.'
              : 'This order came back to us.'}
            {ended && ` ${when(ended.at)}.`}
          </p>
        </div>
      </section>
    );
  }

  const current = Math.max(0, stepIndexFor(status));

  /** Nothing is committed until the payment clears. */
  const unpaid = status === 'pending' && paymentStatus !== 'paid';

  /** The first time this step's status was recorded, if it ever was. */
  const reachedAt = (step: Step): string | null => {
    const row = history.find((h) => step.matches.includes(h.toStatus));
    return row ? row.at : null;
  };

  return (
    <section className="panel px-6 py-7 lg:px-8" aria-label="Order progress">
      <ol className="relative grid grid-cols-5 gap-2">
        {/* The rail behind the dots, and the portion of it already travelled.
            Both are inset by a tenth of the width at each end so the line
            starts and stops under the first and last dot rather than running
            off the edge of the row. */}
        <span
          aria-hidden
          className="absolute left-[10%] right-[10%] top-[21px] h-[2px] rounded-pill bg-line-bright"
        />
        <span
          aria-hidden
          className="absolute top-[21px] h-[2px] rounded-pill bg-white transition-[width] duration-700 ease-silk"
          style={{
            left: '10%',
            width: `${(unpaid ? 0 : current / (STEPS.length - 1)) * 80}%`,
          }}
        />

        {STEPS.map((step, i) => {
          /**
           * Delivered is the end of the road, so the last step is drawn as
           * completed rather than as "where it currently is". An amber
           * in-progress dot on a parcel already in someone's hands reads as
           * though something is still outstanding.
           */
          const finished = status === 'delivered' && i === STEPS.length - 1;
          const done = (i < current || finished) && !unpaid;
          const active = i === current && !finished;
          /** The step the order is stuck on for want of a payment. */
          const waiting = unpaid && i === current;
          const at = reachedAt(step);
          const Icon = step.icon;

          return (
            <li key={step.key} className="relative flex flex-col items-center text-center">
              <span
                className={[
                  'flex h-[42px] w-[42px] items-center justify-center rounded-full border-2 transition-colors duration-500',
                  done
                    ? 'border-white bg-white text-black'
                    : waiting
                      ? // Open ring, not filled: this step has been reached
                        // but not completed, and a solid disc reads as done.
                        'border-amber bg-transparent text-amber'
                      : active
                        ? 'border-amber bg-amber text-black'
                        : 'border-line-bright bg-base text-ink-faint',
                ].join(' ')}
              >
                {done ? (
                  <Check size={19} strokeWidth={3} aria-hidden />
                ) : waiting ? (
                  <Clock size={18} strokeWidth={2.4} aria-hidden />
                ) : (
                  <Icon size={18} strokeWidth={2.2} aria-hidden />
                )}
              </span>

              <p
                className={`mt-3 font-display text-[13px] font-bold uppercase tracking-[0.04em] ${
                  done || active ? 'text-ink-bright' : 'text-ink-faint'
                }`}
              >
                {step.label}
              </p>

              {/* The blurb only on the step the order is actually at — on
                  every step it becomes a wall of grey text that nobody
                  reads and that pushes the row twice as tall. */}
              {(active || finished) && (
                <p
                  className={`mt-0.5 font-sans text-[11.5px] leading-tight ${
                    finished ? 'text-ink-dim' : 'text-amber'
                  }`}
                >
                  {waiting
                    ? 'Not confirmed until paid'
                    : status === 'partially_shipped'
                      ? 'Part of it is on its way'
                      : step.blurb}
                </p>
              )}

              {at && (
                <p className="mt-1 font-sans text-[11px] leading-tight text-ink-faint">{when(at)}</p>
              )}

              {/* Screen readers get the state as words; the colour and the
                  tick are not available to them. */}
              <span className="sr-only">
                {done
                  ? 'completed'
                  : waiting
                    ? 'reached, waiting for payment'
                    : active
                      ? 'current step'
                      : 'not yet reached'}
              </span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
