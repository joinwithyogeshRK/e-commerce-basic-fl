import { requireUser } from '@/core/security/guards';

/**
 * Customer account boundary. Everything below this layout is private to the
 * signed-in user; individual pages additionally assert ownership of whatever
 * resource they load by id.
 */
export const dynamic = 'force-dynamic';

export default async function AccountLayout({ children }: { children: React.ReactNode }) {
  await requireUser('/account');
  return <>{children}</>;
}
