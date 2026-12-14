import { cookies } from 'next/headers';
import { route } from '@/core/http/handler';
import { enforceRateLimit, POLICIES } from '@/core/security/rate-limit';
import { verifyOtpSchema, type VerifyOtpBody } from '@/modules/identity/validation';
import { verifyOtp } from '@/modules/identity/otp-service';
import { normalisePhone } from '@/core/security/phone';
import { mergeGuestCart } from '@/modules/cart/cart-service';
import { mergeGuestWishlist } from '@/modules/cart/wishlist-service';
import { clearedGuestCookie, hashGuestToken, readGuestToken } from '@/modules/cart/identity';
import { log } from '@/core/observability/context';
import { SESSION_COOKIE, sessionCookieOptions } from '@/core/security/session';
import { env } from '@/core/config/env';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Destinations a verified user may be sent to, by role. */
function landingFor(roles: string[], next?: string): string {
  if (next) return next;
  // Staff land in the admin area; everyone else in their account. The seller
  // branch that used to sit here pointed at /seller/dashboard, which was
  // deleted with the seller domain — a legacy `seller` role grant would have
  // sent a signed-in user to a 404 with no way back.
  const staff = ['super_admin', 'admin', 'support', 'catalog_manager'];
  if (roles.some((r) => staff.includes(r))) return '/admin';
  return '/account';
}

/**
 * POST /api/v1/auth/otp/verify
 *
 * Consumes a challenge atomically, resolves or provisions the account, rotates
 * the session and sets the cookie.
 */
export const POST = route<VerifyOtpBody>(
  {
    auth: 'none',
    rateLimit: POLICIES.otpVerifyByIp,
    schemas: { body: verifyOtpSchema },
  },
  async ({ body, req, setHeader }) => {
    const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
    const userAgent = req.headers.get('user-agent') ?? undefined;

    const phone = normalisePhone(body.phone, body.country ?? env.DEFAULT_PHONE_COUNTRY);
    await enforceRateLimit(`phone:${phone.e164}`, POLICIES.otpVerifyByPhone);

    const result = await verifyOtp({
      phone: phone.e164,
      code: body.code,
      defaultCountry: body.country,
      ip,
      userAgent,
    });

    const jar = await cookies();
    jar.set(SESSION_COOKIE, result.session.token, sessionCookieOptions(result.session.expiresAt));

    /*
     * Fold any guest cart and wishlist into the account that just signed in.
     *
     * The destination is `result.userId` from the verified OTP exchange, and
     * the source is located purely by the hash of the guest cookie on THIS
     * request. Neither comes from the request body, so there is no shape of
     * input that merges one person's guest cart into another's account.
     *
     * Failure here must not fail the sign-in: a shopper who cannot get into
     * their account because a cart merge threw is far worse off than one who
     * has to re-add an item. The outcome is reported back so the UI can say
     * what happened.
     */
    const guestToken = readGuestToken(req);
    let mergeSummary: {
      cartLinesMerged: number;
      cartLinesSkipped: { sku: string | null; reason: string }[];
      cartLinesReduced: { sku: string; requested: number; applied: number }[];
      wishlistItemsMerged: number;
    } | null = null;

    if (guestToken) {
      const tokenHash = hashGuestToken(guestToken);
      try {
        const [cartMerge, wishlistMerge] = await Promise.all([
          mergeGuestCart(result.userId, tokenHash),
          mergeGuestWishlist(result.userId, tokenHash),
        ]);

        mergeSummary = {
          cartLinesMerged: cartMerge.merged,
          cartLinesSkipped: cartMerge.skipped.map((s) => ({ sku: s.sku, reason: s.reason })),
          cartLinesReduced: cartMerge.reduced.map((r) => ({
            sku: r.sku,
            requested: r.requested,
            applied: r.applied,
          })),
          wishlistItemsMerged: wishlistMerge.merged,
        };
      } catch (e) {
        log().error('cart.guest_merge_failed', { userId: result.userId, error: e });
      } finally {
        // Retire the guest cookie either way. The guest cart row is already
        // marked `merged`, so leaving the cookie would only produce an
        // identity that resolves to nothing.
        setHeader('set-cookie', clearedGuestCookie());
      }
    }

    return {
      userId: result.userId,
      merge: mergeSummary,
      isNewAccount: result.isNewAccount,
      roles: result.roles,
      // `next` was validated as a safe relative path by the schema, so this
      // cannot be turned into an open redirect.
      redirectTo: landingFor(result.roles, body.next),
    };
  }
);
