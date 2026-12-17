import { unstable_cache } from 'next/cache';
import { CartProvider } from '@/components/cart/CartProvider';
import PromoBar from '@/components/chrome/PromoBar';
import { announceableCoupons } from '@/modules/promotions/coupon-service';
import Header from '@/components/chrome/Header';
import Footer from '@/components/chrome/Footer';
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
  const [promo] = await cachedPromo().catch(() => []);

  return (
    <CartProvider>
      {promo && (
        <PromoBar
          code={promo.code}
          description={promo.description}
          endsAt={promo.endsAt ? promo.endsAt.toISOString() : null}
        />
      )}
      <Header />
      <main id="main" className="min-h-[60vh]">
        {children}
      </main>
      <Footer />
      <CartDrawer />
      <StickyCartBar />
    </CartProvider>
  );
}
