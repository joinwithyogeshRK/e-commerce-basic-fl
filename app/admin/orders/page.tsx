import type { Metadata } from 'next';
import { requirePermissionPage } from '@/core/security/guards';
import { PERMISSIONS, can } from '@/core/security/rbac';
import { adminListOrders } from '@/modules/orders/repository';
import { toNumericString } from '@/core/money';
import AdminOrdersView from '@/components/admin/AdminOrdersView';
import type { RawSearchParams } from '@/modules/catalog/page-data';

export const metadata: Metadata = { title: 'Orders' };
export const dynamic = 'force-dynamic';

/** Requires `ORDER_READ_ANY` — support and admin; a catalog manager has none. */
export default async function AdminOrdersPage({
  searchParams,
}: {
  searchParams: Promise<RawSearchParams>;
}) {
  const principal = await requirePermissionPage(PERMISSIONS.ORDER_READ_ANY, '/admin/orders');

  const raw = await searchParams;
  const str = (k: string) => (typeof raw[k] === 'string' ? (raw[k] as string) : undefined);

  const result = await adminListOrders({
    q: str('q'),
    status: str('status'),
    paymentStatus: str('paymentStatus'),
    page: Number(str('page') ?? 1) || 1,
    limit: 25,
  });

  return (
    <AdminOrdersView
      orders={result.items.map((o) => ({
        orderNumber: o.orderNumber,
        status: o.status,
        paymentStatus: o.paymentStatus,
        fulfillmentStatus: o.fulfillmentStatus,
        currency: o.currency,
        grandTotal: toNumericString(o.grandTotal),
        itemCount: o.itemCount,
        customerName: o.customerName,
        phone: o.phone,
        createdAt: o.createdAt.toISOString(),
      }))}
      pagination={{ page: result.page, pages: result.pages, total: result.total }}
      filters={{ q: str('q') ?? '', status: str('status') ?? '', paymentStatus: str('paymentStatus') ?? '' }}
      canWrite={can(principal, PERMISSIONS.ORDER_WRITE_ANY)}
    />
  );
}
