import { Suspense } from 'react';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { requireUser } from '@/core/security/guards';
import { getOrderDetail, serializeOrderDetail } from '@/modules/orders/repository';
import { isRazorpayConfigured } from '@/modules/payments/razorpay';
import OrderDetailView from '@/components/account/OrderDetailView';

export const metadata: Metadata = { title: 'Order' };
export const dynamic = 'force-dynamic';

/**
 * One order.
 *
 * The customer's id is part of the lookup, so another customer's order
 * number renders a 404 — identical to a number that does not exist, which is
 * the right answer to give someone enumerating them.
 */
export default async function OrderDetailPage({
  params,
}: {
  params: Promise<{ orderNumber: string }>;
}) {
  const { orderNumber } = await params;
  const principal = await requireUser(`/account/orders/${orderNumber}`);

  const order = await getOrderDetail(orderNumber, principal.userId);
  if (!order) notFound();

  return (
    // The view reads `?pay=1` with `useSearchParams`, which Next requires be
    // wrapped even on a dynamic page.
    <Suspense fallback={null}>
      <OrderDetailView
        order={serializeOrderDetail(order)}
        // Decided on the server. The browser is told whether it can pay, and
        // never which keys make that true.
        paymentsConfigured={isRazorpayConfigured()}
      />
    </Suspense>
  );
}
