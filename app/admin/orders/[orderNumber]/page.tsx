import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ChevronLeft } from 'lucide-react';
import { requirePermissionPage } from '@/core/security/guards';
import { PERMISSIONS, can } from '@/core/security/rbac';
import {
  getOrderDetail,
  getOrderReservationInfo,
  serializeOrderDetail,
} from '@/modules/orders/repository';
import AdminOrderDetailView from '@/components/admin/AdminOrderDetailView';

export const metadata: Metadata = { title: 'Order' };
export const dynamic = 'force-dynamic';

export default async function AdminOrderDetailPage({
  params,
}: {
  params: Promise<{ orderNumber: string }>;
}) {
  const { orderNumber } = await params;
  const principal = await requirePermissionPage(
    PERMISSIONS.ORDER_READ_ANY,
    `/admin/orders/${orderNumber}`
  );

  // `null` owner is safe here only because ORDER_READ_ANY was asserted above.
  const order = await getOrderDetail(orderNumber, null);
  if (!order) notFound();

  const reservation = await getOrderReservationInfo(orderNumber);

  return (
    <>
      <Link
        href="/admin/orders"
        className="inline-flex items-center gap-1.5 text-[13px] text-ink-muted hover:text-ink"
      >
        <ChevronLeft size={15} /> Orders
      </Link>
      <AdminOrderDetailView
        order={serializeOrderDetail(order)}
        reservation={
          reservation
            ? {
                reservationGroupId: reservation.reservationGroupId,
                expiresAt: reservation.expiresAt?.toISOString() ?? null,
                lines: reservation.lines.map((l) => ({
                  status: l.status,
                  quantity: l.quantity,
                  expiresAt: l.expiresAt.toISOString(),
                })),
              }
            : null
        }
        canWrite={can(principal, PERMISSIONS.ORDER_WRITE_ANY)}
      />
    </>
  );
}
