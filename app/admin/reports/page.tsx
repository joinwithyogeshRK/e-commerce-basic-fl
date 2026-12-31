import type { Metadata } from 'next';
import Link from 'next/link';
import { requirePermissionPage } from '@/core/security/guards';
import { PERMISSIONS } from '@/core/security/rbac';
import { catalogueHealth, salesReport } from '@/modules/platform/admin-readers';
import { AdminHeading, AdminTable } from '@/components/admin/AdminTable';
import { money } from '@/lib/format';
import { toNumericString } from '@/core/money';
import { ORDER_STAGE, words } from '@/lib/admin-words';

export const metadata: Metadata = { title: 'Reports' };
export const dynamic = 'force-dynamic';

type TopRow = { title: string; units: number; revenue: number };

function Stat({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="rounded-2xl border border-line p-5">
      <p className="text-[12px] uppercase tracking-wide2 text-ink-muted">{label}</p>
      <p className="mt-2 font-display text-[26px] font-semibold tabular-nums">{value}</p>
      {note && <p className="mt-1 text-[12px] text-ink-muted">{note}</p>}
    </div>
  );
}

export default async function AdminReportsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requirePermissionPage(PERMISSIONS.REPORT_READ, '/admin/reports');

  const raw = await searchParams;
  const days = Number(typeof raw.days === 'string' ? raw.days : 30) || 30;

  const [report, health] = await Promise.all([salesReport(days), catalogueHealth()]);
  const currency = report.currency ?? 'INR';

  return (
    <>
      <AdminHeading
        eyebrow="Growth"
        title="Reports"
        blurb={
          <>
            Trading over the last {days} days. Revenue counts <strong>paid</strong> orders only — an
            unpaid order is a reservation, not a sale, and counting it is how a dashboard ends up
            disagreeing with the bank.
          </>
        }
      />

      <div className="mt-7 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat
          label="Revenue"
          value={money(Number(toNumericString(report.grossRevenue)), currency)}
          note={`${report.paidOrders} paid order${report.paidOrders === 1 ? '' : 's'}`}
        />
        <Stat
          label="Average order"
          value={
            report.paidOrders > 0
              ? money(Number(toNumericString(report.averageOrderValue)), currency)
              : '—'
          }
          note={report.paidOrders === 0 ? 'No paid orders yet' : undefined}
        />
        <Stat label="Units sold" value={String(report.unitsSold)} />
        <Stat
          label="Published products"
          value={String(health.published)}
          note={`${health.draft} draft · ${health.variants} variants`}
        />
      </div>

      {health.withoutImage > 0 && (
        <p className="mt-4 rounded-2xl border border-clay/40 bg-clay/5 px-4 py-3 text-[13px] text-clay">
          {health.withoutImage} product{health.withoutImage === 1 ? '' : 's'} have no photograph.
          They render with a placeholder on the storefront.
        </p>
      )}

      <h2 className="mt-10 text-[15px] font-medium">Best sellers</h2>
      <AdminTable<TopRow>
        rows={report.topProducts.map((t) => ({
          title: t.title,
          units: t.units,
          revenue: Number(toNumericString(t.revenue)),
        }))}
        rowKey={(r) => r.title}
        empty={
          report.paidOrders === 0
            ? 'Nothing has been paid for yet, so there is nothing to rank.'
            : 'No line items in this window.'
        }
        minWidth={560}
        columns={[
          { header: 'Product', cell: (r) => <span className="font-medium">{r.title}</span> },
          { header: 'Units', cell: (r) => r.units, align: 'right', numeric: true },
          { header: 'Revenue', cell: (r) => money(r.revenue, currency), align: 'right', numeric: true },
        ]}
      />

      <h2 className="mt-10 text-[15px] font-medium">Orders by status</h2>
      <p className="mt-1 text-[12.5px] text-ink-muted">
        Open a row to work through the orders it counts.
      </p>
      {/*
        Each row is a link to the orders it counts.
        A number on a report is the start of a job — "nineteen not paid for"
        is only useful if the next click is those nineteen. It was a dead
        figure, and the operator had to go to Orders and rebuild the filter
        by hand to act on it.
      */}
      <AdminTable<{ status: string; n: number }>
        rows={report.byStatus}
        rowKey={(r) => r.status}
        empty="No orders in this window."
        minWidth={360}
        columns={[
          {
            header: 'Status',
            cell: (r) => (
              <Link
                href={`/admin/orders?status=${encodeURIComponent(r.status)}`}
                className="underline-offset-4 hover:text-red hover:underline"
              >
                {words(ORDER_STAGE, r.status)}
              </Link>
            ),
          },
          {
            header: 'Orders',
            cell: (r) => (
              <Link
                href={`/admin/orders?status=${encodeURIComponent(r.status)}`}
                className="underline-offset-4 hover:text-red hover:underline"
              >
                {r.n}
              </Link>
            ),
            align: 'right',
            numeric: true,
          },
        ]}
      />
    </>
  );
}
