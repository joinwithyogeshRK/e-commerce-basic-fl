import type { Metadata } from 'next';
import Link from 'next/link';
import { eq } from 'drizzle-orm';
import { MapPin, Package, Pencil, ShieldCheck } from 'lucide-react';
import { requireUser } from '@/core/security/guards';
import { getDb } from '@/core/db/client';
import { users } from '@/modules/identity/schema';
import { listAddresses } from '@/modules/identity/address-service';
import { listCustomerOrders } from '@/modules/orders/repository';

export const metadata: Metadata = { title: 'Profile' };
export const dynamic = 'force-dynamic';

/**
 * Who the shop thinks you are.
 *
 * ── What this replaces ─────────────────────────────────────────────────────
 * A `RouteSkeleton` reading "Profile — NOT IMPLEMENTED — depends on: Profile
 * service". The account icon in the header points Clerk's "Manage account"
 * at this URL, so the one page a customer reaches by clicking their own
 * avatar announced that it did not exist. The read models it claimed to be
 * waiting for were already there.
 *
 * ── Why there is no name field to edit ─────────────────────────────────────
 * Because the shop has nowhere to put one. `users` carries an email, a
 * status and timestamps; the authentication identity is a phone number in
 * `phone_identities`. The only name anybody has given us is the one on a
 * delivery address, so that is what is shown, labelled as what it is. An
 * editable "Full name" box here would write to a column that does not
 * exist, or invent one that nothing else reads.
 *
 * Everything shown is therefore real and already stored. Where a detail is
 * genuinely absent — most customers have no email — it says so plainly
 * rather than printing an empty row.
 */
export default async function ProfilePage() {
  const principal = await requireUser('/account/profile');

  const [row] = await getDb()
    .select({ email: users.email, createdAt: users.createdAt, clerkUserId: users.clerkUserId })
    .from(users)
    .where(eq(users.id, principal.userId))
    .limit(1);

  const [addresses, orders] = await Promise.all([
    listAddresses(principal.userId),
    listCustomerOrders(principal.userId, 1, 1),
  ]);

  const primary = addresses.find((a) => a.isDefault) ?? addresses[0] ?? null;
  const orderCount = orders.total ?? orders.items.length;
  const since = row?.createdAt
    ? new Date(row.createdAt).toLocaleDateString('en-IN', {
        day: 'numeric',
        month: 'long',
        year: 'numeric',
      })
    : null;

  return (
    <div className="shell py-12 lg:py-16">
      <header className="mb-10">
        <p className="eyebrow mb-3">Account</p>
        <h1 className="font-display text-d-sm font-bold uppercase text-ink-bright">
          {primary?.fullName ?? principal.phoneE164 ?? principal.email ?? 'Your profile'}
        </h1>
        {since && (
          <p className="mt-2 font-sans text-[13.5px] text-ink-dim">Shopping here since {since}</p>
        )}
      </header>

      <div className="grid gap-8 lg:grid-cols-[1.2fr_1fr]">
        <section>
          <h2 className="font-display text-[15px] font-bold uppercase tracking-label text-ink-dim">
            Your details
          </h2>
          <dl className="mt-4 divide-y divide-line-soft border border-line bg-surface">
            <Row
              label="Name"
              value={primary?.fullName ?? null}
              empty="Add a delivery address and we will use the name on it."
              note={primary ? 'From your delivery address.' : undefined}
            />
            <Row
              label="Mobile"
              value={principal.phoneE164}
              empty="Not on file."
              note={principal.phoneE164 ? 'How we reach you about a delivery.' : undefined}
            />
            <Row
              label="Email"
              value={row?.email ?? principal.email ?? null}
              empty="Not on file. Orders are confirmed by phone."
            />
            <Row
              label="Sign in"
              value={row?.clerkUserId ? 'Email or social account' : 'One-time code by SMS'}
            />
          </dl>

          <h2 className="mt-10 font-display text-[15px] font-bold uppercase tracking-label text-ink-dim">
            Delivery address
          </h2>
          <div className="mt-4 border border-line bg-surface p-6">
            {primary ? (
              <>
                <address className="space-y-0.5 font-sans text-[13.5px] not-italic leading-relaxed text-ink-dim">
                  <p className="font-display text-[15px] font-bold uppercase tracking-tight text-ink-bright">
                    {primary.fullName}
                  </p>
                  <p>{primary.line1}</p>
                  {primary.line2 && <p>{primary.line2}</p>}
                  {primary.landmark && <p>{primary.landmark}</p>}
                  <p>
                    {primary.city}, {primary.state} {primary.postalCode}
                  </p>
                  <p>{primary.phone}</p>
                </address>
                <Link href="/account/addresses" className="btn-ghost btn-sm mt-5">
                  <Pencil size={13} />
                  {addresses.length > 1
                    ? `Manage ${addresses.length} addresses`
                    : 'Edit or add another'}
                </Link>
              </>
            ) : (
              <>
                <p className="font-sans text-[13.5px] text-ink-dim">
                  No address saved yet. One is needed before an order can be delivered.
                </p>
                <Link href="/account/addresses" className="btn-primary btn-sm mt-5">
                  <MapPin size={13} /> Add an address
                </Link>
              </>
            )}
          </div>
        </section>

        <aside className="space-y-3">
          <Tile
            href="/account/orders"
            icon={<Package size={18} strokeWidth={1.75} />}
            title="Orders"
            detail={orderCount === 0 ? 'Nothing ordered yet' : `${orderCount} placed`}
          />
          <Tile
            href="/account/addresses"
            icon={<MapPin size={18} strokeWidth={1.75} />}
            title="Addresses"
            detail={addresses.length === 0 ? 'None saved' : `${addresses.length} saved`}
          />
          <div className="border border-line bg-surface p-6">
            <p className="flex items-center gap-2 font-display text-[14px] font-bold uppercase text-ink-bright">
              <ShieldCheck size={16} strokeWidth={1.75} /> Your details
            </p>
            {/* Said here because this is the page where somebody wonders. */}
            <p className="mt-2 font-sans text-[12.5px] leading-relaxed text-ink-dim">
              We hold what is above and nothing more — no card details ever touch this site,
              and your number is used to reach you about a delivery.
            </p>
          </div>
          <form action="/api/v1/auth/logout" method="post">
            <button type="submit" className="btn-ghost btn-sm w-full">
              Sign out
            </button>
          </form>
        </aside>
      </div>
    </div>
  );
}

function Row({
  label,
  value,
  empty,
  note,
}: {
  label: string;
  value: string | null;
  /** Shown instead of the value when there is none — never a blank row. */
  empty?: string;
  note?: string;
}) {
  return (
    <div className="flex flex-wrap items-baseline gap-x-6 gap-y-1 px-6 py-4">
      <dt className="min-w-[90px] font-sans text-[12px] uppercase tracking-label text-ink-faint">
        {label}
      </dt>
      <dd className="flex-1">
        <span
          className={`font-sans text-[14px] ${value ? 'text-ink-bright' : 'text-ink-dim'}`}
        >
          {value ?? empty ?? '—'}
        </span>
        {note && <span className="mt-0.5 block font-sans text-[12px] text-ink-faint">{note}</span>}
      </dd>
    </div>
  );
}

function Tile({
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
      className="group block border border-line bg-surface p-6 transition-colors hover:border-line-bright"
    >
      <span className="text-ink-dim transition-colors group-hover:text-ink-bright">{icon}</span>
      <p className="mt-3 font-display text-[16px] font-bold uppercase text-ink-bright">{title}</p>
      <p className="mt-0.5 font-sans text-[13px] text-ink-dim">{detail}</p>
    </Link>
  );
}
