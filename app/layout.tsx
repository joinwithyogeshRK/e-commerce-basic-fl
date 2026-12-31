import type { Metadata, Viewport } from 'next';
import { Roboto_Condensed, Instrument_Sans } from 'next/font/google';
import './globals.css';
import { cachedStorefrontIdentity } from '@/modules/platform/storefront-identity';
import { ToastProvider } from '@/lib/toast';
import ClerkWrapper from '@/components/auth/ClerkWrapper';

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

/**
 * The tab title and the sentence search engines show.
 *
 * A function rather than a constant because the shop's own name is now
 * editable from Settings, and a constant evaluated at build time would keep
 * showing the old one until the next deployment.
 */
export async function generateMetadata(): Promise<Metadata> {
  const identity = await cachedStorefrontIdentity();
  return {
    title: {
      default: `${identity.name} — ${identity.description}`,
      template: `%s · ${identity.name}`,
    },
    description: identity.description,
    // `app/icon.svg` is picked up automatically for the tab icon; this adds the
    // explicit /favicon.ico alias, which browsers request regardless.
    icons: { icon: '/icon.svg', shortcut: '/icon.svg', apple: '/icon.svg' },
  };
}

export const viewport: Viewport = {
  themeColor: '#0B0B0B',
  width: 'device-width',
  initialScale: 1,
};

/**
 * Document shell only.
 *
 * The storefront chrome — header, footer, cart drawer, sticky bag bar — used
 * to live here, which meant the admin rendered inside a shop: its own header
 * below the shop's, and a floating "1 item in your bag" bar over the orders
 * table. Worse, every admin page loaded and ran the cart provider.
 *
 * So the shop now lives in the `(storefront)` route group with its own
 * layout, and this holds only what genuinely belongs to every page: fonts,
 * the stylesheet, and toasts, which both surfaces use.
 */
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <ClerkWrapper>
      <html lang="en" className={`${condensed.variable} ${body.variable}`}>
        <body className="min-h-screen bg-base font-sans text-ink">
          <ToastProvider>{children}</ToastProvider>
        </body>
      </html>
    </ClerkWrapper>
  );
}
