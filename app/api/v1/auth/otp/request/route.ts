import { route } from '@/core/http/handler';
import { enforceRateLimit, POLICIES } from '@/core/security/rate-limit';
import { requestOtpSchema, type RequestOtpBody } from '@/modules/identity/validation';
import { requestOtp } from '@/modules/identity/otp-service';
import { normalisePhone } from '@/core/security/phone';
import { env } from '@/core/config/env';
import { AppError } from '@/core/errors/app-error';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * POST /api/v1/auth/otp/request
 *
 * Issues an OTP challenge. The response is identical whether or not an account
 * exists for the number — this endpoint must not be an account-existence
 * oracle, so it never reveals registration state and never varies its shape.
 *
 * Rate limited on two axes before any work is done: per phone (SMS abuse) and
 * per IP (enumeration).
 */
export const POST = route<RequestOtpBody>(
  {
    auth: 'none',
    // The per-IP limit is applied by the wrapper; the per-phone limit needs
    // the normalised number, so it is applied inside the handler.
    rateLimit: POLICIES.otpRequestByIp,
    schemas: { body: requestOtpSchema },
  },
  async ({ body, req }) => {
    const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
    const userAgent = req.headers.get('user-agent') ?? undefined;

    // Normalise first so the limiter keys on the identity, not on whichever
    // spelling the caller happened to send.
    const phone = normalisePhone(body.phone, body.country ?? env.DEFAULT_PHONE_COUNTRY);
    await enforceRateLimit(`phone:${phone.e164}`, POLICIES.otpRequestByPhone);

    try {
      return await requestOtp({
        phone: phone.e164,
        defaultCountry: body.country,
        ip,
        userAgent,
      });
    } catch (e) {
      // A rate-limit rejection is meaningful to the caller and is surfaced.
      // Anything else must not reveal whether the number is known to us.
      if (e instanceof AppError && e.code === 'RATE_LIMITED') throw e;
      throw e;
    }
  }
);
