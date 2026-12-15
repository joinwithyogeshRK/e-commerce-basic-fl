/**
 * Store identity and storefront feature switches.
 *
 * Anything the business has not actually decided lives here as an explicit
 * `false`, not as copy baked into a component. The previous storefront
 * advertised free shipping, 30-day returns, 48-hour dispatch and two discount
 * codes that no part of the system could honour; the fix is that a claim now
 * has to be switched on deliberately, by someone who knows it is true.
 */

export const site = {
  name: 'ATLASCO',
  wordmark: 'ATLASCO',
  tagline: 'Built for the ones who do not blend in.',
  description:
    'Performance apparel and training gear. Engineered fabrics, considered fit, made to be worn hard.',
} as const;

/**
 * Storefront capability flags.
 *
 * Each of these maps to something the backend can or cannot currently do.
 * Turning one on without the matching service behind it puts a promise on the
 * page that the store cannot keep — which is exactly what the last build did.
 */
export const features = {
  /** Promotion engine. No coupon/bundle service exists — `/admin/promotions`
   *  is a stub and `/api/v1/checkout/quote` always returns `discount: 0.00`.
   *  The bundle components are built and ready; this switch is what makes
   *  them honest. */
  bundleOffers: false,

  /** Reviews module does not exist. The catalogue API returns `rating: null`.
   *  Review UI renders from real data only, and hides itself when there is
   *  none — it never invents a star average or a review count. */
  reviews: false,

  /** No courier integration, no AWB, no tracking. Until there is, the store
   *  makes no delivery-time claim at all. */
  deliveryEstimates: false,

  /** No returns service. */
  returns: false,

  /** Wishlist is genuinely server-backed (`/api/v1/wishlist`). */
  wishlist: true,
} as const;

/** Nav is data, so the header and footer cannot drift apart. */
export const primaryNav = [
  { label: 'Home', href: '/' },
  { label: 'New Arrivals', href: '/shop?sort=newest' },
  { label: 'Shop All', href: '/shop' },
] as const;

/**
 * Bundle pricing tiers.
 *
 * The reference storefront's homepage is built around "any 2 for X, any 3 for
 * Y". Reproducing that layout is fine; reproducing the *prices* is not, until
 * a promotion engine exists to honour them. `features.bundleOffers` gates the
 * price tiles only — the band, its headline and its category cards render
 * either way, so the page keeps its shape and loses only the claim.
 */
export const bundleTiers: { label: string; total: string; each: string; best?: boolean }[] = [];

/**
 * The closing image band. Pure imagery, no claim attached, so it is safe to
 * ship with placeholder photography.
 */
export const feed = [
  { src: '/catalog/hoodie-shadow.jpg', alt: 'Hooded figure in a parking structure' },
  { src: '/catalog/tee-street.jpg', alt: 'Street portrait' },
  { src: '/catalog/jacket-storm.jpg', alt: 'Outerwear on a staircase' },
  { src: '/catalog/pant-tactical.jpg', alt: 'Panelled trousers, seated' },
  { src: '/catalog/crew-ash.jpg', alt: 'Crew neck, crouched' },
  { src: '/catalog/jacket-night.jpg', alt: 'Jacket and beanie at night' },
] as const;

/** Rotating announcement lines. Nothing here promises anything operational. */
export const announcements = [
  'Built for the ones who do not blend in.',
  'Short runs. Checked by hand.',
  'New arrivals every month.',
] as const;

/**
 * Social accounts. Empty by default: the footer renders this list, so an
 * account appears on the site exactly when it exists, and never as a dead
 * icon that goes nowhere.
 */
export const social: { label: string; href: string }[] = [];

export const footerLinks = {
  shop: [
    { label: 'Shop All', href: '/shop' },
    { label: 'New Arrivals', href: '/shop?sort=newest' },
    { label: 'On Sale', href: '/shop?onSale=1' },
    { label: 'Collections', href: '/collections' },
  ],
  account: [
    { label: 'Sign in', href: '/login' },
    { label: 'Your orders', href: '/account/orders' },
    { label: 'Addresses', href: '/account/addresses' },
    { label: 'Wishlist', href: '/wishlist' },
  ],
} as const;
