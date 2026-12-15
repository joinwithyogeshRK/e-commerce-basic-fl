'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Menu, Search, ShoppingBag, User, X } from 'lucide-react';
import { announcements, site } from '@/lib/site';
import { useCart } from '@/components/cart/CartProvider';
import SearchOverlay from '@/components/chrome/SearchOverlay';
import Wordmark from '@/components/chrome/Wordmark';

type NavItem = { label: string; href: string; children?: { label: string; href: string }[] };

/**
 * Primary navigation.
 *
 * Built from the live category tree would be ideal, but the header is a client
 * component and the tree is a server read; the shape below mirrors the
 * catalogue's top level and each link resolves through `/shop`, so an empty
 * category degrades to an empty listing rather than a 404.
 */
const NAV: NavItem[] = [
  { label: 'Home', href: '/' },
  { label: 'New Arrivals', href: '/shop?sort=newest' },
  {
    label: "Men's",
    href: '/category/men',
    children: [
      { label: 'All Men’s', href: '/category/men' },
      { label: 'Tops', href: '/shop?category=men&type=top' },
      { label: 'Outerwear', href: '/shop?category=men&type=outerwear' },
    ],
  },
  {
    label: "Women's",
    href: '/category/women',
    children: [
      { label: 'All Women’s', href: '/category/women' },
      { label: 'Dresses', href: '/shop?category=women&type=dress' },
    ],
  },
  { label: 'Accessories', href: '/category/accessories' },
  { label: 'Sale', href: '/shop?onSale=1' },
];

export default function Header() {
  const { cart, setOpen } = useCart();
  const pathname = usePathname();
  const [stuck, setStuck] = useState(false);
  const [menu, setMenu] = useState(false);
  const [search, setSearch] = useState(false);
  const [line, setLine] = useState(0);

  // The announcement bar cycles. One line at a time, slowly — it is ambient,
  // not something a shopper should feel obliged to read.
  useEffect(() => {
    if (announcements.length < 2) return;
    const id = setInterval(() => setLine((i) => (i + 1) % announcements.length), 5000);
    return () => clearInterval(id);
  }, []);

  // The announcement bar scrolls away; the nav row pins. Tracking this in
  // state (rather than `position: sticky` alone) is what lets the pinned row
  // take on a solid ground and a hairline.
  useEffect(() => {
    const onScroll = () => setStuck(window.scrollY > 40);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  useEffect(() => {
    setMenu(false);
    setSearch(false);
  }, [pathname]);

  useEffect(() => {
    document.body.style.overflow = menu ? 'hidden' : '';
    return () => {
      document.body.style.overflow = '';
    };
  }, [menu]);

  const count = cart.totalQuantity;

  return (
    <>
      {/* Announcement — the only place the store speaks in its own voice
          before the customer has asked for anything. */}
      <div className="hidden border-b border-line-soft bg-black sm:block">
        <div className="shell flex h-9 items-center justify-center">
          <p
            key={line}
            className="font-sans text-[12px] uppercase tracking-label text-ink-dim animate-fade-up"
          >
            {announcements[line] ?? site.tagline}
          </p>
        </div>
      </div>

      <header
        className={[
          'sticky top-0 z-50 transition-colors duration-300 ease-silk',
          stuck ? 'border-b border-line bg-black/95 backdrop-blur-md' : 'bg-black',
        ].join(' ')}
      >
        <div className="shell flex h-16 items-center gap-4 lg:h-20">
          {/* Mobile: menu button takes the left slot so the wordmark stays centred. */}
          <button
            type="button"
            onClick={() => setMenu(true)}
            aria-label="Open menu"
            className="-ml-2 p-2 text-ink-bright lg:hidden"
          >
            <Menu size={22} strokeWidth={1.75} />
          </button>

          <Link href="/" className="shrink-0" aria-label={`${site.name} home`}>
            <Wordmark className="h-6 w-auto text-ink-bright lg:h-7" />
          </Link>

          <nav className="hidden flex-1 items-center justify-center gap-7 lg:flex xl:gap-9">
            {NAV.map((item) => (
              <div key={item.label} className="group relative">
                <Link
                  href={item.href}
                  className="flex items-center gap-1 py-6 font-display text-[15px] font-bold uppercase tracking-[0.03em] text-ink-bright transition-colors hover:text-red"
                >
                  {item.label}
                  {item.children && (
                    <svg width="9" height="6" viewBox="0 0 9 6" aria-hidden className="mt-0.5">
                      <path d="M1 1l3.5 3.5L8 1" stroke="currentColor" strokeWidth="1.5" fill="none" />
                    </svg>
                  )}
                </Link>

                {item.children && (
                  <div className="invisible absolute left-1/2 top-full w-56 -translate-x-1/2 border border-line bg-surface opacity-0 shadow-lift transition-all duration-200 ease-silk group-hover:visible group-hover:opacity-100 group-focus-within:visible group-focus-within:opacity-100">
                    {item.children.map((c) => (
                      <Link
                        key={c.href}
                        href={c.href}
                        className="block border-b border-line-soft px-4 py-3 font-sans text-[13px] text-ink last:border-0 hover:bg-surface-2 hover:text-ink-bright"
                      >
                        {c.label}
                      </Link>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </nav>

          <div className="ml-auto flex items-center gap-1 lg:ml-0 lg:gap-2">
            <button
              type="button"
              onClick={() => setSearch(true)}
              aria-label="Search"
              className="p-2 text-ink-bright transition-colors hover:text-red"
            >
              <Search size={20} strokeWidth={1.75} />
            </button>
            <Link
              href="/account/orders"
              aria-label="Your account"
              className="hidden p-2 text-ink-bright transition-colors hover:text-red sm:block"
            >
              <User size={20} strokeWidth={1.75} />
            </Link>
            <button
              type="button"
              onClick={() => setOpen(true)}
              aria-label={count > 0 ? `Bag, ${count} item${count === 1 ? '' : 's'}` : 'Bag, empty'}
              className="relative p-2 text-ink-bright transition-colors hover:text-red"
            >
              <ShoppingBag size={20} strokeWidth={1.75} />
              {count > 0 && (
                <span className="absolute -right-0.5 -top-0.5 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-red px-1 font-display text-[11px] font-bold leading-none text-white">
                  {count}
                </span>
              )}
            </button>
          </div>
        </div>
      </header>

      {/* Mobile drawer */}
      {menu && (
        <div className="fixed inset-0 z-[70] lg:hidden">
          <button
            type="button"
            aria-label="Close menu"
            onClick={() => setMenu(false)}
            className="absolute inset-0 bg-black/70 backdrop-blur-sm"
          />
          <div className="absolute inset-y-0 left-0 flex w-[86%] max-w-sm flex-col border-r border-line bg-base animate-slide-in-right">
            <div className="flex h-16 items-center justify-between border-b border-line px-5">
              <Wordmark className="h-5 w-auto text-ink-bright" />
              <button type="button" onClick={() => setMenu(false)} aria-label="Close menu" className="p-2 text-ink">
                <X size={20} />
              </button>
            </div>
            <nav className="flex-1 overflow-y-auto px-5 py-4">
              {NAV.map((item) => (
                <div key={item.label} className="border-b border-line-soft py-1">
                  <Link
                    href={item.href}
                    className="block py-3 font-display text-[19px] font-bold uppercase text-ink-bright"
                  >
                    {item.label}
                  </Link>
                  {item.children?.map((c) => (
                    <Link
                      key={c.href}
                      href={c.href}
                      className="block py-2 pl-3 font-sans text-[13px] text-ink-dim"
                    >
                      {c.label}
                    </Link>
                  ))}
                </div>
              ))}
            </nav>
            <div className="border-t border-line px-5 py-4">
              <Link href="/account/orders" className="btn-ghost w-full">
                Your account
              </Link>
            </div>
          </div>
        </div>
      )}

      <SearchOverlay open={search} onClose={() => setSearch(false)} />
    </>
  );
}
