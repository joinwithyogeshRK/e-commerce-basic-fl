import { CartProvider } from '@/components/cart/CartProvider';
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
export default function StorefrontLayout({ children }: { children: React.ReactNode }) {
  return (
    <CartProvider>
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
