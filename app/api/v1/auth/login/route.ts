import { cookies } from 'next/headers';
import { route } from '@/core/http/handler';
import { POLICIES } from '@/core/security/rate-limit';
import { loginSchema, type LoginInput } from '@/modules/identity/validation';
import { login } from '@/modules/identity/auth-service';
import { SESSION_COOKIE, sessionCookieOptions } from '@/core/security/session';

export const runtime = 'nodejs';
// Authentication must never be served from a cache.
export const dynamic = 'force-dynamic';

export const POST = route<LoginInput>(
  { auth: 'none', rateLimit: POLICIES.login, schemas: { body: loginSchema } },
  async ({ body, req }) => {
    const result = await login(body, {
      ip: req.headers.get('x-forwarded-for')?.split(',')[0]?.trim(),
      userAgent: req.headers.get('user-agent') ?? undefined,
    });

    const jar = await cookies();
    jar.set(SESSION_COOKIE, result.session.token, sessionCookieOptions(result.session.expiresAt));

    return { userId: result.userId, email: result.email };
  }
);
