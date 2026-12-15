import type { Metadata, Viewport } from 'next';
import { Roboto_Condensed, Instrument_Sans } from 'next/font/google';
import './globals.css';
import { site } from '@/lib/site';
import { ToastProvider } from '@/lib/toast';
import { CartProvider } from '@/components/cart/CartProvider';
import Header from '@/components/chrome/Header';
import Footer from '@/components/chrome/Footer';
import CartDrawer from '@/components/cart/CartDrawer';
import StickyCartBar from '@/components/cart/StickyCartBar';

/** Condensed grotesque for everything structural — headings, prices, buttons. */
const condensed = Roboto_Condensed({
  subsets: ['latin'],
  weight: ['400', '700'],
  variable: '--font-condensed',
  display: 'swap',
});

/** Reading face: descriptions, form fields, fine print. */
const body = Instrument_Sans({
  subsets: ['latin'],
  variable: '--font-body',
  display: 'swap',
});

export const metadata: Metadata = {
  title: {
    default: `${site.name} — ${site.description}`,
    template: `%s · ${site.name}`,
  },
  description: site.description,
};

export const viewport: Viewport = {
  themeColor: '#0B0B0B',
  width: 'device-width',
  initialScale: 1,
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${condensed.variable} ${body.variable}`}>
      <body className="min-h-screen bg-base font-sans text-ink">
        <ToastProvider>
          <CartProvider>
            <Header />
            <main id="main" className="min-h-[60vh]">
              {children}
            </main>
            <Footer />
            <CartDrawer />
            <StickyCartBar />
          </CartProvider>
        </ToastProvider>
      </body>
    </html>
  );
}
