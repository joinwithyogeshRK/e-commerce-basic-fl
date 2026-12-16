import type { Metadata } from 'next';
import Link from 'next/link';
import { Package } from 'lucide-react';
import { requireUser } from '@/core/security/guards';
import { listCustomerOrders, serializeOrderSummary } from '@/modules/orders/repository';
import OrderHistoryView from '@/components/account/OrderHistoryView';
import type { RawSearchParams } from '@/modules/catalog/page-data';

export const metadata: Metadata = { title: 'Your orders' };
export const dynamic = 'force-dynamic';

/**
 * Order history.
 *
 * Scoped to the signed-in customer by `requireUser`; the page takes no
 * customer parameter, so there is nothing in the URL to tamper with.
 */
export default async function OrdersPage({
  searchParams,
}: {
  searchParams: Promise<RawSearchParams>;
}) {
  const principal = await requireUser('/account/orders');
  const raw = await searchParams;
  const page = Number(typeof raw.page === 'string' ? raw.page : 1) || 1;

  const result = await listCustomerOrders(principal.userId, page, 20);

  if (result.items.length === 0) {
    return (
      <div className="shell py-10">
        <h1 className="font-display text-[clamp(1.9rem,4vw,2.8rem)] font-semibold tracking-tight">
          Your orders
        </h1>
        <div className="card mt-8 flex flex-col items-center gap-3 px-6 py-24 text-center">
          <Package size={22} className="text-ink-muted" />
          <p className="font-display text-[22px]">No orders yet</p>
          <Link href="/shop" className="btn-primary mt-3">Start shopping</Link>
        </div>
      </div>
    );
  }

  return (
    <OrderHistoryView
      orders={result.items.map(serializeOrderSummary)}
      pagination={{ page: result.page, pages: result.pages, total: result.total }}
    />
  );
}
