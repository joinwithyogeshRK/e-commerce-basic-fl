import type { Metadata } from 'next';
import { cachedStorefrontIdentity } from '@/modules/platform/storefront-identity';
import { listHomeSections } from '@/modules/platform/home-sections';
import HomeSections from '@/components/home/HomeSections';

export async function generateMetadata(): Promise<Metadata> {
  const identity = await cachedStorefrontIdentity();
  return {
    // `absolute` opts out of the root layout's `%s · ATLASCO` template, which
    // was appending the brand to a string that already began with it:
    // "ATLASCO — Performance apparel… · ATLASCO".
    title: { absolute: `${identity.name} — ${identity.description}` },
  };
}

export const dynamic = 'force-dynamic';

/**
 * The home page.
 *
 * Every band, its order, and its content now come from `home_sections`.
 * This file used to be a hardcoded sequence of JSX with the art direction,
 * the copy and the queries all typed into it — which meant changing a
 * headline was a deploy.
 *
 * With no rows configured, `listHomeSections` returns the arrangement the
 * site shipped with, so the page is identical until someone edits it.
 */
export default async function HomePage() {
  const sections = await listHomeSections();
  return <HomeSections sections={sections} />;
}
