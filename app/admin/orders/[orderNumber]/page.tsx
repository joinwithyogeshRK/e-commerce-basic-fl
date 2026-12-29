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
import FulfillmentPanel from '@/components/admin/FulfillmentPanel';
import { readFulfillment } from '@/modules/fulfillment/fulfillment-service';
import { getDb } from '@/core/db/client';
import { eq } from 'drizzle-orm';
import { users } from '@/modules/identity/schema';
import { orders as ordersTable } from '@/modules/orders/schema';
import { money } from '@/lib/format';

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

  /**
   * The customer's own contact details.
   *
   * The address snapshot carries a name and a phone, but not an email —
   * Shiprocket asks for one, and the only place it exists is the account the
   * order was placed from. Read here rather than snapshotted, because an
   * email is a way to reach someone now, not a historical fact about the
   * order.
   */
  const [account] = await getDb()
    // The phone lives on `phone_identities`, not on the user — an account
    // can have more than one. The address snapshot already carries the
    // number the customer gave for this delivery, which is the one a courier
    // should ring, so only the email is needed here.
    .select({ email: users.email })
    .from(ordersTable)
    .leftJoin(users, eq(users.id, ordersTable.userId))
    .where(eq(ordersTable.orderNumber, orderNumber))
    .limit(1);

  const fulfillment = await readFulfillment(orderNumber);
  const detail = serializeOrderDetail(order);
  const addr = detail.shippingAddress as Record<string, string | null>;

  return (
    <>
      <Link
        href="/admin/orders"
        className="inline-flex items-center gap-1.5 text-[13px] text-ink-muted hover:text-ink"
      >
        <ChevronLeft size={15} /> Orders
      </Link>
      <AdminOrderDetailView
        order={detail}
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

      {fulfillment && (
        <FulfillmentPanel
          orderNumber={orderNumber}
          paymentStatus={detail.paymentStatus}
          orderStatus={detail.status}
          canWrite={can(principal, PERMISSIONS.ORDER_WRITE_ANY)}
          initial={{
            status: fulfillment.status,
            nextStatuses: fulfillment.nextStatuses,
            shipment: fulfillment.shipment
              ? {
                  providerOrderId: fulfillment.shipment.providerOrderId,
                  awbCode: fulfillment.shipment.awbCode,
                  courierName: fulfillment.shipment.courierName,
                  trackingUrl: fulfillment.shipment.trackingUrl,
                  shippedAt: fulfillment.shipment.shippedAt?.toISOString() ?? null,
                  deliveredAt: fulfillment.shipment.deliveredAt?.toISOString() ?? null,
                  weightGrams: fulfillment.shipment.weightGrams,
                  lengthCm: fulfillment.shipment.lengthCm,
                  widthCm: fulfillment.shipment.widthCm,
                  heightCm: fulfillment.shipment.heightCm,
                  notes: fulfillment.shipment.notes,
                }
              : null,
            events: fulfillment.events.map((e) => ({
              fromStatus: e.fromStatus,
              toStatus: e.toStatus,
              note: e.note,
              at: e.at.toISOString(),
            })),
          }}
          facts={{
            orderNumber,
            customerName: addr.fullName ?? '',
            phone: addr.phone ?? '',
            email: account?.email ?? '',
            line1: addr.line1 ?? '',
            line2: addr.line2 ?? '',
            landmark: addr.landmark ?? '',
            city: addr.city ?? '',
            state: addr.state ?? '',
            postalCode: addr.postalCode ?? '',
            orderValue: money(Number(detail.totals.grandTotal), detail.currency),
            items: detail.items.map((i) => ({
              title: i.productTitle,
              sku: i.sku,
              quantity: i.quantity,
            })),
          }}
        />
      )}
    </>
  );
}
