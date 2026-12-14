import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowUpRight } from 'lucide-react';
import { requirePermissionPage } from '@/core/security/guards';
import { PERMISSIONS } from '@/core/security/rbac';
import { adminListOrders } from '@/modules/orders/repository';
import { getInventorySummary } from '@/modules/inventory/repository';
import { toNumericString } from '@/core/money';
import { dateShort, money } from '@/lib/format';

export const metadata: Metadata = { title: 'Overview' };
export const dynamic = 'force-dynamic';

/**
 * Admin overview.
 *
 * Rebuilt against the real services. The page this replaced read from
 * `localStorage` and showed a seeded catalogue: it reported 22 products live
 * and "no orders yet" on a database holding 10 products and a real pending
 * order, and listed low stock for items the business does not sell. Staff
 * reordering against those numbers would have been acting on fiction.
 *
 * Every figure below is a read. Where a figure is not yet computable — order
 * revenue needs a payment integration before it means anything — the tile
 * says so rather than printing a zero that looks like a fact.
 */
export default async function AdminOverviewPage() {
  await requirePermissionPage(PERMISSIONS.ORDER_READ_ANY, '/admin');

  const [orders, inventory] = await Promise.all([
    adminListOrders({ page: 1, limit: 6 }),
    getInventorySummary(),
  ]);

  const recent = orders.items ?? [];

  return (
    <div className="space-y-8">
      <header>
        <p className="eyebrow mb-2">Overview</p>
        <h1 className="font-display text-[28px] font-bold uppercase text-ink-bright">
          Store at a glance
        </h1>
      </header>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Tile
          label="Orders"
          value={String(orders.total ?? recent.length)}
          note="All time"
          href="/admin/orders"
        />
        <Tile
          label="Awaiting payment"
          value={String(recent.filter((o) => o.paymentStatus === 'unpaid').length)}
          note="In the last 6"
          href="/admin/orders?payment=unpaid"
        />
        <Tile
          label="Tracked variants"
          value={String(inventory.trackedVariants ?? 0)}
          note={`${inventory.untrackedVariants ?? 0} never received`}
          href="/admin/inventory"
        />
        <Tile
          label="Low stock"
          value={String(inventory.lowStock ?? 0)}
          note="At or below reorder point"
          href="/admin/inventory?lowOnly=1"
          alert={(inventory.lowStock ?? 0) > 0}
        />
      </div>

      {/* Revenue is deliberately absent: no payment provider is integrated, so
          every order sits unpaid and any revenue figure would be a zero that
          reads as a business fact rather than a missing integration. */}
      <p className="border border-line bg-surface px-5 py-4 font-sans text-[13px] text-ink-dim">
        Revenue is not reported yet. No payment provider is integrated, so every order
        is <span className="text-ink-bright">unpaid</span> by definition — a revenue
        tile here would show zero for a reason that has nothing to do with trading.
      </p>

      <section>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="font-display text-[18px] font-bold uppercase text-ink-bright">
            Recent orders
          </h2>
          <Link
            href="/admin/orders"
            className="font-sans text-[12.5px] text-ink-dim hover:text-ink-bright"
          >
            View all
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
                  {['Order', 'Placed', 'Customer', 'Status', 'Payment', 'Total'].map((h) => (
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
                      <span className="offer-chip">{o.status}</span>
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={
                          o.paymentStatus === 'paid' ? 'offer-chip text-ink-bright' : 'flag'
                        }
                      >
                        {o.paymentStatus}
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

      <section>
        <h2 className="mb-3 font-display text-[18px] font-bold uppercase text-ink-bright">
          Catalogue
        </h2>
        <div className="flex flex-wrap gap-2.5">
          <Link href="/admin/products" className="btn-ghost btn-sm">
            Products
          </Link>
          <Link href="/admin/products/new" className="btn-primary btn-sm">
            Add a product
          </Link>
          <Link href="/admin/inventory" className="btn-ghost btn-sm">
            Inventory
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
  alert = false,
}: {
  label: string;
  value: string;
  note: string;
  href: string;
  alert?: boolean;
}) {
  return (
    <Link
      href={href}
      className="group border border-line bg-surface px-5 py-5 transition-colors hover:border-line-bright"
    >
      <div className="flex items-start justify-between">
        <p className="font-sans text-[10.5px] font-medium uppercase tracking-label text-ink-faint">
          {label}
        </p>
        <ArrowUpRight
          size={14}
          className="text-ink-faint transition-colors group-hover:text-ink-bright"
        />
      </div>
      <p
        className={[
          'mt-3 font-display text-[34px] font-bold leading-none tabular-nums',
          alert ? 'text-red' : 'text-ink-bright',
        ].join(' ')}
      >
        {value}
      </p>
      <p className="mt-1.5 font-sans text-[12px] text-ink-dim">{note}</p>
    </Link>
  );
}
