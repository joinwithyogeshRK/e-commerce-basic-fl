import type { Metadata } from 'next';
import { requirePermissionPage } from '@/core/security/guards';
import { PERMISSIONS } from '@/core/security/rbac';
import { listCoupons } from '@/modules/platform/admin-readers';
import { AdminHeading, AdminTable, Chip } from '@/components/admin/AdminTable';
import { money } from '@/lib/format';
import { toNumericString } from '@/core/money';

export const metadata: Metadata = { title: 'Promotions' };
export const dynamic = 'force-dynamic';

type Row = Awaited<ReturnType<typeof listCoupons>>[number];

/**
 * `discount_value` is a bare integer whose meaning depends on the type:
 * basis points for a percentage, minor units for a fixed amount. Rendering
 * it without branching turns "15% off" into "₹0.15 off".
 */
function describeDiscount(r: Row): string {
  if (r.discountType === 'free_shipping') return 'Free delivery';
  if (r.discountType === 'percentage') return `${r.discountValue / 100}% off`;
  return `${money(r.discountValue / 100, r.currency ?? 'INR')} off`;
}

function window(r: Row): string {
  const fmt = (d: Date | null) =>
    d ? d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : null;
  const from = fmt(r.startsAt);
  const to = fmt(r.endsAt);
  if (!from && !to) return 'No end date';
  if (from && to) return `${from} → ${to}`;
  return from ? `From ${from}` : `Until ${to}`;
}

export default async function AdminPromotionsPage() {
  await requirePermissionPage(PERMISSIONS.PROMOTION_WRITE, '/admin/promotions');
  const rows = await listCoupons();

  return (
    <>
      <AdminHeading
        eyebrow="Growth"
        title="Promotions"
        blurb="Discount codes and what they have cost so far. Read-only: a coupon that can be created from this screen is a discount with no record of who approved it, so codes are created with the catalogue and reviewed here."
      />

      <AdminTable<Row>
        rows={rows}
        rowKey={(r) => r.id}
        empty="No discount codes exist. Checkout applies none, and the storefront advertises none."
        minWidth={900}
        columns={[
          { header: 'Code', cell: (r) => <span className="font-mono text-[12.5px] font-medium">{r.code}</span> },
          {
            header: 'Discount',
            cell: (r) => (
              <>
                <span className="font-medium">{describeDiscount(r)}</span>
                {r.minSpend && (
                  <div className="text-[12px] text-ink-muted">
                    over {money(Number(toNumericString(r.minSpend)), r.currency ?? 'INR')}
                  </div>
                )}
              </>
            ),
          },
          { header: 'Active window', cell: (r) => <span className="text-ink-muted">{window(r)}</span> },
          {
            header: 'Used',
            cell: (r) => (
              <>
                {r.usageCount}
                {r.usageLimit ? <span className="text-ink-muted"> / {r.usageLimit}</span> : null}
              </>
            ),
            align: 'right',
            numeric: true,
          },
          {
            header: 'Per customer',
            cell: (r) => r.perUserLimit ?? <span className="text-ink-muted">unlimited</span>,
            align: 'right',
            numeric: true,
          },
          {
            header: 'Status',
            cell: (r) => <Chip tone={r.isActive ? 'good' : 'neutral'}>{r.isActive ? 'live' : 'off'}</Chip>,
          },
        ]}
      />
    </>
  );
}
