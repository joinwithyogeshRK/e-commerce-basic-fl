import { unstable_cache } from 'next/cache';
import { CartProvider } from '@/components/cart/CartProvider';
import SignInGate from '@/components/auth/SignInGate';
import PromoBar from '@/components/chrome/PromoBar';
import { announceableCoupons } from '@/modules/promotions/coupon-service';
import Header, { type NavItem } from '@/components/chrome/Header';
import { getCategoryTree } from '@/modules/catalog/repository';
import { isClerkConfigured } from '@/core/security/clerk-session';
import Footer from '@/components/chrome/Footer';
import { cachedStorefrontIdentity } from '@/modules/platform/storefront-identity';
import CartDrawer from '@/components/cart/CartDrawer';
import StickyCartBar from '@/components/cart/StickyCartBar';

/**
 * The shop.
 *
 * A route group, so none of these URLs change — `(storefront)` contributes
 * nothing to the path. It exists to draw a line the application did not have:
 * the cart provider, the bag drawer and the sticky bag bar belong to
 * customers, and `/admin` should never mount them.
 */
/**
 * The navigation, built from the categories that actually exist.
 *
 * ── Why this is not a constant in the header any more ──────────────────────
 * It was, and it pointed at filters that did not exist: "Tops" linked to
 * `?type=top` when the only product types are apparel, footwear, accessory
 * and other. The link rendered, the page loaded, and it showed the whole
 * catalogue. A hardcoded menu cannot be wrong about the catalogue if it is
 * not derived from the catalogue — so now it is.
 *
 * Only categories holding products appear. A menu entry leading to an empty
 * listing is a dead end the shopper has to discover by walking into it.
 */
const navigation = unstable_cache(
  async (): Promise<NavItem[]> => {
    const tree = await getCategoryTree();

    const departments: NavItem[] = tree
      .filter((node) => (node.children ?? []).length > 0 || node.productCount > 0)
      .map((node) => {
        const children = (node.children ?? [])
          .filter((child) => child.productCount > 0)
          .map((child) => ({
            label: child.name,
            href: `/category/${child.slug}`,
          }));

        return {
          label: node.name,
          href: `/category/${node.slug}`,
          children:
            children.length > 0
              ? [{ label: `All ${node.name}`, href: `/category/${node.slug}` }, ...children]
              : undefined,
        };
      });

    return [
      { label: 'Home', href: '/' },
      { label: 'New Arrivals', href: '/shop?sort=newest' },
      ...departments,
      { label: 'Sale', href: '/shop?onSale=1' },
    ];
  },
  ['storefront:navigation'],
  { tags: ['categories'], revalidate: 300 }
);

/**
 * The live offer, cached.
 *
 * Read on every storefront page, changes only when somebody edits a coupon.
 * Sixty seconds is short enough that ending a promotion takes effect while
 * somebody is still looking at the site, and long enough that the bar is not
 * a database query per page view.
 */
const cachedPromo = unstable_cache(
  () => announceableCoupons('USD'),
  ['storefront:promo'],
  { tags: ['catalog:promotions'], revalidate: 60 }
);

export default async function StorefrontLayout({ children }: { children: React.ReactNode }) {
  // Nothing renders unless a code is genuinely claimable right now, so the
  // bar cannot advertise something checkout would refuse.
  const [[promo], identity] = await Promise.all([
    cachedPromo().catch(() => []),
    cachedStorefrontIdentity(),
  ]);

  return (
    <SignInGate enabled={isClerkConfigured()}>
      <CartProvider>
      {promo && (
        <PromoBar
          code={promo.code}
          description={promo.description}
          endsAt={promo.endsAt ? promo.endsAt.toISOString() : null}
        />
      )}
      <Header
        nav={await navigation()}
        identity={identity}
        clerkEnabled={isClerkConfigured()}
      />
      <main id="main" className="min-h-[60vh]">
        {children}
      </main>
      <Footer />
      <CartDrawer />
      <StickyCartBar />
    </CartProvider>
      </SignInGate>
  );
}
