import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowRight, Check } from 'lucide-react';
import { requirePermissionPage } from '@/core/security/guards';
import { PERMISSIONS } from '@/core/security/rbac';
import { adminListOrders } from '@/modules/orders/repository';
import { getInventorySummary } from '@/modules/inventory/repository';
import {
  getDashboardCounts,
  getDashboardRevenue,
  listOrdersAwaitingDispatch,
} from '@/modules/platform/dashboard';
import { toNumericString } from '@/core/money';
import { dateShort, money } from '@/lib/format';
import { ORDER_STAGE, PAYMENT_WORDS, words } from '@/lib/admin-words';

export const metadata: Metadata = { title: 'Today' };
export const dynamic = 'force-dynamic';

/**
 * The shop's opening screen.
 *
 * ── What it is for ─────────────────────────────────────────────────────────
 * Answering one question — what do I have to do right now — before it
 * answers any other. The version this replaces opened with four tiles of
 * warehouse vocabulary ("Tracked variants 196 / 5 never received") and a
 * paragraph stating that no payment provider was integrated, which had
 * stopped being true: Razorpay is live and orders have been paid for. A
 * dashboard that is confidently wrong about whether the shop takes money is
 * worse than no dashboard.
 *
 * So the order is: the jobs waiting, then what the shop has taken, then the
 * recent activity. Every number links to the screen where you act on it.
 *
 * ── On counting ────────────────────────────────────────────────────────────
 * The counts come from `modules/platform/dashboard`, which counts whole
 * tables. The old tiles counted the six rows the page had already loaded and
 * labelled the result "Awaiting payment", which made the tile a measure of
 * the page size rather than of the shop.
 */
export default async function AdminOverviewPage() {
  await requirePermissionPage(PERMISSIONS.ORDER_READ_ANY, '/admin');

  const [recentPage, inventory, counts, revenue, toPack] = await Promise.all([
    adminListOrders({ page: 1, limit: 6 }),
    getInventorySummary(),
    getDashboardCounts(),
    getDashboardRevenue(),
    listOrdersAwaitingDispatch(6),
  ]);

  const recent = recentPage.items ?? [];

  /**
   * The work list. Each entry is a real job with a place to do it; an entry
   * at zero is not shown, because a row reading "0 returns to deal with" is
   * noise on a screen whose whole purpose is to say what is left.
   */
  const jobs = [
    {
      count: counts.awaitingDispatch,
      one: 'paid order to pack and send',
      many: 'paid orders to pack and send',
      href: '/admin/orders?paymentStatus=paid',
      urgent: true,
    },
    {
      count: counts.openReturns,
      one: 'return to deal with',
      many: 'returns to deal with',
      href: '/admin/returns',
      urgent: true,
    },
    {
      count: inventory.outOfStock,
      one: 'item has sold out',
      many: 'items have sold out',
      href: '/admin/inventory?lowStock=true',
      urgent: true,
    },
    {
      count: inventory.lowStock,
      one: 'item is running low',
      many: 'items are running low',
      href: '/admin/inventory?lowStock=true',
      urgent: false,
    },
    {
      count: counts.pendingReviews,
      one: 'customer review to approve',
      many: 'customer reviews to approve',
      href: '/admin/reviews',
      urgent: false,
    },
    {
      count: inventory.untrackedVariants,
      one: 'item has no stock count yet',
      many: 'items have no stock count yet',
      href: '/admin/inventory',
      urgent: false,
    },
  ].filter((j) => j.count > 0);

  return (
    <div className="space-y-9">
      <header>
        <h1 className="font-display text-[28px] font-bold uppercase text-ink-bright">Today</h1>
        <p className="mt-1 font-sans text-[13.5px] text-ink-dim">
          Everything waiting for you, and what the shop has taken so far.
        </p>
      </header>

      {/* ---- 1. What needs doing ---- */}
      <section>
        <h2 className="mb-3 font-display text-[15px] font-bold uppercase tracking-label text-ink-bright">
          Needs you
        </h2>

        {jobs.length === 0 ? (
          <p className="flex items-center gap-2.5 border border-line bg-surface px-5 py-5 font-sans text-[14px] text-ink">
            <Check size={17} className="shrink-0 text-ink-bright" />
            Nothing is waiting. Every order is sent, every return is closed and stock is
            healthy.
          </p>
        ) : (
          <ul className="divide-y divide-line-soft border border-line bg-surface">
            {jobs.map((job) => (
              <li key={job.one}>
                <Link
                  href={job.href}
                  className="group flex items-center gap-4 px-5 py-4 transition-colors hover:bg-ink/5"
                >
                  <span
                    className={[
                      'min-w-[2.5rem] font-display text-[26px] font-bold leading-none tabular-nums',
                      job.urgent ? 'text-red' : 'text-ink-bright',
                    ].join(' ')}
                  >
                    {job.count}
                  </span>
                  <span className="flex-1 font-sans text-[14px] text-ink">
                    {job.count === 1 ? job.one : job.many}
                  </span>
                  <ArrowRight
                    size={15}
                    className="shrink-0 text-ink-faint transition-colors group-hover:text-ink-bright"
                  />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* ---- 2. What the shop has taken ---- */}
      <section>
        <h2 className="mb-3 font-display text-[15px] font-bold uppercase tracking-label text-ink-bright">
          Money taken
        </h2>

        {/*
          Revenue sits on its own row rather than inside the tile grid. There
          is one line per currency and the shop may gain another, so a fixed
          four-column grid would reflow into a ragged second row the moment it
          did. A list grows downwards without rearranging anything beside it.
        */}
        {revenue.length === 0 ? (
          <p className="border border-line bg-surface px-5 py-5 font-sans text-[13.5px] text-ink-dim">
            No order has been paid for yet. This fills in as soon as one is.
          </p>
        ) : (
          <ul className="divide-y divide-line-soft border border-line bg-surface">
            {revenue.map((line) => (
              <li key={line.currency}>
                <Link
                  href="/admin/orders?paymentStatus=paid"
                  className="group flex flex-wrap items-baseline gap-x-4 gap-y-1 px-5 py-4 transition-colors hover:bg-ink/5"
                >
                  <span className="font-display text-[30px] font-bold leading-none tabular-nums text-ink-bright">
                    {money(Number(toNumericString(line.total)), line.currency)}
                  </span>
                  <span className="font-sans text-[13px] text-ink-dim">
                    across {line.orders} paid {line.orders === 1 ? 'order' : 'orders'}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}

        <div className="mt-3 grid gap-3 sm:grid-cols-3">
          <Tile
            label="Orders placed"
            value={String(counts.totalOrders)}
            note="since the shop opened"
            href="/admin/orders"
          />
          <Tile
            label="On the way"
            value={String(counts.inTransit)}
            note="with the courier now"
            href="/admin/orders"
          />
          <Tile
            label="Never paid for"
            value={String(counts.neverPaid)}
            note="customer left before paying"
            href="/admin/orders?paymentStatus=unpaid"
          />
        </div>
      </section>

      {/* ---- 3. The actual queue, oldest first ---- */}
      {toPack.length > 0 && (
        <section>
          <div className="mb-3 flex items-center justify-between">
            <h2 className="font-display text-[15px] font-bold uppercase tracking-label text-ink-bright">
              Waiting to be sent
            </h2>
            <Link
              href="/admin/orders?paymentStatus=paid"
              className="font-sans text-[12.5px] text-ink-dim hover:text-ink-bright"
            >
              See all
            </Link>
          </div>
          <ul className="divide-y divide-line-soft border border-line bg-surface">
            {toPack.map((o) => (
              <li key={o.orderNumber}>
                <Link
                  href={`/admin/orders/${o.orderNumber}`}
                  className="group flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-3.5 transition-colors hover:bg-ink/5"
                >
                  <span className="font-display text-[13.5px] font-bold text-ink-bright">
                    {o.orderNumber}
                  </span>
                  <span className="font-sans text-[13px] text-ink">{o.customerName ?? '—'}</span>
                  <span className="font-sans text-[12.5px] text-ink-dim">
                    placed {o.placedAt ? dateShort(o.placedAt) : '—'}
                  </span>
                  <span className="ml-auto font-display text-[14px] font-bold text-ink-bright">
                    {money(Number(toNumericString(o.grandTotal)), o.currency)}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* ---- 4. Recent activity ---- */}
      <section>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="font-display text-[15px] font-bold uppercase tracking-label text-ink-bright">
            Latest orders
          </h2>
          <Link
            href="/admin/orders"
            className="font-sans text-[12.5px] text-ink-dim hover:text-ink-bright"
          >
            See all
          </Link>
        </div>

        {recent.length === 0 ? (
          <p className="border border-line bg-surface px-5 py-10 text-center font-sans text-[13.5px] text-ink-dim">
            No orders yet.
          </p>
        ) : (
          <div className="overflow-x-auto border border-line bg-surface">
            <table className="w-full min-w-[640px] text-left">
              <thead>
                <tr className="border-b border-line">
                  {['Order', 'Placed', 'Customer', 'Stage', 'Payment', 'Total'].map((h) => (
                    <th
                      key={h}
                      className="px-4 py-3 font-sans text-[10.5px] font-medium uppercase tracking-label text-ink-faint"
                    >
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {recent.map((o) => (
                  <tr key={o.orderNumber} className="border-b border-line-soft last:border-0">
                    <td className="px-4 py-3">
                      <Link
                        href={`/admin/orders/${o.orderNumber}`}
                        className="font-display text-[13.5px] font-bold text-ink-bright hover:text-red"
                      >
                        {o.orderNumber}
                      </Link>
                    </td>
                    <td className="px-4 py-3 font-sans text-[13px] text-ink-dim">
                      {o.placedAt ? dateShort(o.placedAt) : '—'}
                    </td>
                    <td className="px-4 py-3 font-sans text-[13px] text-ink">
                      {o.customerName ?? '—'}
                    </td>
                    <td className="px-4 py-3">
                      <span className="offer-chip">{words(ORDER_STAGE, o.status)}</span>
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={
                          o.paymentStatus === 'paid' ? 'offer-chip text-ink-bright' : 'flag'
                        }
                      >
                        {words(PAYMENT_WORDS, o.paymentStatus)}
                      </span>
                    </td>
                    <td className="px-4 py-3 font-display text-[14px] font-bold text-ink-bright">
                      {money(Number(toNumericString(o.grandTotal)), o.currency)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* ---- 5. Starting a job that isn't on the list ---- */}
      <section>
        <h2 className="mb-3 font-display text-[15px] font-bold uppercase tracking-label text-ink-bright">
          Start something
        </h2>
        <div className="flex flex-wrap gap-2.5">
          <Link href="/admin/products/new" className="btn-primary btn-sm">
            Add a product
          </Link>
          <Link href="/admin/inventory" className="btn-ghost btn-sm">
            Update stock
          </Link>
          <Link href="/admin/promotions" className="btn-ghost btn-sm">
            Create a discount code
          </Link>
          <Link href="/admin/home" className="btn-ghost btn-sm">
            Change the home page
          </Link>
        </div>
      </section>
    </div>
  );
}

function Tile({
  label,
  value,
  note,
  href,
}: {
  label: string;
  value: string;
  note: string;
  href: string;
}) {
  return (
    <Link
      href={href}
      className="group border border-line bg-surface px-5 py-5 transition-colors hover:border-line-bright"
    >
      <p className="font-sans text-[10.5px] font-medium uppercase tracking-label text-ink-faint">
        {label}
      </p>
      <p className="mt-3 font-display text-[26px] font-bold leading-none tabular-nums text-ink-bright">
        {value}
      </p>
      <p className="mt-1.5 font-sans text-[12px] text-ink-dim">{note}</p>
    </Link>
  );
}
