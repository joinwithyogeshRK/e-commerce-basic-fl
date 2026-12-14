import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowUpRight, Heart, MapPin, Package } from 'lucide-react';
import { requireUser } from '@/core/security/guards';
import { listCustomerOrders } from '@/modules/orders/repository';
import { listAddresses } from '@/modules/identity/address-service';
import { features } from '@/lib/site';

export const metadata: Metadata = { title: 'Your account' };
export const dynamic = 'force-dynamic';

/**
 * Account hub.
 *
 * This is where `POST /auth/otp/verify` sends a customer (`redirectTo:
 * "/account"`), so it is the first thing anyone sees after signing in. It
 * used to render "Not implemented — blocked on account read models", which
 * made a working sign-in look like a broken one. The read models it was
 * waiting for already existed; this page just uses them.
 */
export default async function AccountPage() {
  const principal = await requireUser('/account');

  const [orders, addresses] = await Promise.all([
    listCustomerOrders(principal.userId, 1, 1),
    listAddresses(principal.userId),
  ]);

  const orderCount = orders.total ?? orders.items.length;

  return (
    <div className="shell py-12 lg:py-16">
      <header className="mb-10">
        <p className="eyebrow mb-3">Account</p>
        <h1 className="font-display text-d-sm font-bold uppercase text-ink-bright">
          {principal.phoneE164 ?? principal.email ?? 'Your account'}
        </h1>
      </header>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <Card
          href="/account/orders"
          icon={<Package size={20} strokeWidth={1.75} />}
          title="Orders"
          detail={
            orderCount === 0
              ? 'No orders yet'
              : `${orderCount} order${orderCount === 1 ? '' : 's'}`
          }
        />
        <Card
          href="/account/addresses"
          icon={<MapPin size={20} strokeWidth={1.75} />}
          title="Addresses"
          detail={
            addresses.length === 0
              ? 'None saved'
              : `${addresses.length} saved`
          }
        />
        {features.wishlist && (
          <Card
            href="/wishlist"
            icon={<Heart size={20} strokeWidth={1.75} />}
            title="Wishlist"
            detail="Everything you saved"
          />
        )}
      </div>

      <div className="mt-10 border-t border-line pt-8">
        <form action="/api/v1/auth/logout" method="post">
          <button type="submit" className="btn-ghost btn-sm">
            Sign out
          </button>
        </form>
      </div>
    </div>
  );
}

function Card({
  href,
  icon,
  title,
  detail,
}: {
  href: string;
  icon: React.ReactNode;
  title: string;
  detail: string;
}) {
  return (
    <Link
      href={href}
      className="group border border-line bg-surface p-6 transition-colors hover:border-line-bright"
    >
      <div className="flex items-start justify-between">
        <span className="text-ink-dim transition-colors group-hover:text-ink-bright">{icon}</span>
        <ArrowUpRight
          size={15}
          className="text-ink-faint transition-colors group-hover:text-ink-bright"
        />
      </div>
      <h2 className="mt-5 font-display text-[20px] font-bold uppercase text-ink-bright">
        {title}
      </h2>
      <p className="mt-1 font-sans text-[13px] text-ink-dim">{detail}</p>
    </Link>
  );
}
