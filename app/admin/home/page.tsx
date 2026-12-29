import type { Metadata } from 'next';
import { requirePermissionPage } from '@/core/security/guards';
import { PERMISSIONS } from '@/core/security/rbac';
import { homeSectionsConfigured, listHomeSections } from '@/modules/platform/home-sections';
import HomeSectionsView from '@/components/admin/HomeSectionsView';

export const metadata: Metadata = { title: 'Home page' };
export const dynamic = 'force-dynamic';

/**
 * The home page's composition.
 *
 * Hidden sections are included: an operator cannot turn one back on from a
 * screen that does not show it.
 */
export default async function AdminHomePage() {
  await requirePermissionPage(PERMISSIONS.SETTINGS_WRITE, '/admin/home');

  const [sections, configured] = await Promise.all([
    listHomeSections({ includeHidden: true }),
    homeSectionsConfigured(),
  ]);

  return <HomeSectionsView initialSections={sections} initialConfigured={configured} />;
}
