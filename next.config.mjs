/**
 * @type {import('next').NextConfig}
 *
 * ── Why the headers block exists ───────────────────────────────────────────
 * It did not, and the application sent no security headers at all — no
 * `nosniff`, no framing policy, no referrer policy. Found while testing the
 * upload path: a PHP script sent as `Content-Type: image/jpeg` was stored
 * and served back under that type, and without `nosniff` a browser that
 * sniffs rather than believes the header will render whatever it finds. The
 * upload path now reads the real type from the file's magic number, which
 * closes that door; these headers are the second lock on it.
 */
const securityHeaders = [
  // Believe the Content-Type. This is what stops a file served as an image
  // being executed as something else.
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  // No framing. The admin has destructive one-click actions — delete a
  // product, delete an account — and a transparent iframe over a page the
  // customer thinks is something else is how those get pressed.
  { key: 'X-Frame-Options', value: 'DENY' },
  // Send the origin to other sites, the full path only to ourselves. Order
  // pages and admin URLs carry identifiers that have no business appearing
  // in a third party's logs.
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  // Nothing here needs a camera, a microphone or a location.
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=()' },
];

const nextConfig = {
  reactStrictMode: true,
  images: { formats: ['image/avif', 'image/webp'] },
  async headers() {
    return [{ source: '/:path*', headers: securityHeaders }];
  },
};
export default nextConfig;
