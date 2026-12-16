import type { Metadata } from 'next';
import Link from 'next/link';
import { requirePermissionPage } from '@/core/security/guards';
import { PERMISSIONS } from '@/core/security/rbac';
import { listReturns } from '@/modules/platform/admin-readers';
import { AdminHeading, AdminTable, Chip } from '@/components/admin/AdminTable';
import { money } from '@/lib/format';
import { toNumericString } from '@/core/money';

export const metadata: Metadata = { title: 'Returns' };
export const dynamic = 'force-dynamic';

type Row = Awaited<ReturnType<typeof listReturns>>[number];

const TONES: Record<string, 'neutral' | 'good' | 'warn' | 'bad'> = {
  requested: 'warn',
  approved: 'good',
  rejected: 'bad',
  in_transit: 'neutral',
  received: 'good',
  refunded: 'good',
  closed: 'neutral',
};

export default async function AdminReturnsPage() {
  await requirePermissionPage(PERMISSIONS.RETURN_MANAGE_ANY, '/admin/returns');
  const rows = await listReturns();
  const open = rows.filter((r) => r.status === 'requested').length;

  return (
    <>
      <AdminHeading
        eyebrow="Operations"
        title="Returns"
        blurb="Return requests against placed orders. Refund amounts shown are what has been recorded against the return, not what has been paid back — a refund is settled with the payment provider, and this screen does not claim it has been."
        aside={
          open > 0 ? (
            <p className="rounded-full border border-clay/40 bg-clay/5 px-3.5 py-2 text-[12px] text-clay">
              {open} awaiting a decision
            </p>
          ) : null
        }
      />

      <AdminTable<Row>
        rows={rows}
        rowKey={(r) => r.id}
        empty="No returns have been requested."
        minWidth={820}
        columns={[
          { header: 'Return', cell: (r) => <span className="font-mono text-[12.5px] font-medium">{r.returnNumber}</span> },
          {
            header: 'Order',
            cell: (r) => (
              <Link href={`/admin/orders/${r.orderNumber}`} className="font-mono text-[12.5px] hover:underline">
                {r.orderNumber}
              </Link>
            ),
          },
          {
            header: 'Requested',
            cell: (r) =>
              r.createdAt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }),
          },
          {
            header: 'Reason',
            cell: (r) => <span className="line-clamp-2 max-w-sm text-ink-muted">{r.reason ?? '—'}</span>,
          },
          { header: 'Items', cell: (r) => r.itemCount, align: 'right', numeric: true },
          {
            header: 'Refund',
            cell: (r) =>
              r.refundTotal === null ? (
                <span className="text-ink-muted">—</span>
              ) : (
                money(Number(toNumericString(r.refundTotal)), r.currency)
              ),
            align: 'right',
            numeric: true,
          },
          {
            header: 'Status',
            cell: (r) => <Chip tone={TONES[r.status] ?? 'neutral'}>{r.status.replace(/_/g, ' ')}</Chip>,
          },
        ]}
      />
    </>
  );
}
