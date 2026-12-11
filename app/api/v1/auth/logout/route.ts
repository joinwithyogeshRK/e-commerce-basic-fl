import { cookies } from 'next/headers';
import { route } from '@/core/http/handler';
import { revokeSession, SESSION_COOKIE } from '@/core/security/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const POST = route(
  { auth: 'optional' },
  async ({ principal }) => {
    if (principal) await revokeSession(principal.sessionId);
    const jar = await cookies();
    jar.delete(SESSION_COOKIE);
    return { signedOut: true };
  }
);
