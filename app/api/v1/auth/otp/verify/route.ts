import { cookies } from 'next/headers';
import { route } from '@/core/http/handler';
import { enforceRateLimit, POLICIES } from '@/core/security/rate-limit';
import { verifyOtpSchema, type VerifyOtpBody } from '@/modules/identity/validation';
import { verifyOtp } from '@/modules/identity/otp-service';
import { normalisePhone } from '@/core/security/phone';
import { SESSION_COOKIE, sessionCookieOptions } from '@/core/security/session';
import { env } from '@/core/config/env';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Destinations a verified user may be sent to, by role. */
function landingFor(roles: string[], next?: string): string {
  if (next) return next;
  if (roles.includes('super_admin') || roles.includes('admin') || roles.includes('support')) {
    return '/admin';
  }
  if (roles.includes('seller') || roles.includes('seller_staff')) return '/seller/dashboard';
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
  async ({ body, req }) => {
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

    return {
      userId: result.userId,
      isNewAccount: result.isNewAccount,
      roles: result.roles,
      // `next` was validated as a safe relative path by the schema, so this
      // cannot be turned into an open redirect.
      redirectTo: landingFor(result.roles, body.next),
    };
  }
);
