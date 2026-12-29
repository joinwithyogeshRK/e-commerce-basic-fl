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
      <div className="shell py-9 lg:py-12">
        <p className="eyebrow">Account</p>
        <h1 className="mt-2.5 font-display text-[clamp(2rem,4.5vw,3rem)] font-bold uppercase leading-none tracking-tight text-ink-bright">
          Your orders
        </h1>
        <div className="panel mt-8 flex flex-col items-center gap-4 px-6 py-24 text-center">
          <Package size={24} className="text-ink-faint" aria-hidden />
          <p className="font-display text-[24px] font-bold uppercase tracking-tight text-ink-bright">
            No orders yet
          </p>
          <p className="max-w-xs font-sans text-[13.5px] text-ink-dim">
            Anything you buy will show up here, with its progress and a copy of
            the invoice.
          </p>
          <Link href="/shop" className="btn-primary mt-2">
            Start shopping
          </Link>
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
