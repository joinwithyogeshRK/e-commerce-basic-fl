import { route } from '@/core/http/handler';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Returns the resolved principal. Permissions are sent as an array so the UI
 *  can hide what the user cannot do — the server still enforces it. */
export const GET = route({ auth: 'optional' }, async ({ principal }) => {
  if (!principal) return { authenticated: false as const };
  return {
    authenticated: true as const,
    user: { id: principal.userId, email: principal.email },
    roles: principal.roles,
    permissions: [...principal.permissions],
    sellerIds: principal.sellerIds,
  };
});
