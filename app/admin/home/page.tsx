import type { Metadata } from 'next';
import { requirePermissionPage } from '@/core/security/guards';
import { PERMISSIONS } from '@/core/security/rbac';
import { homeSectionsConfigured, listHomeSections } from '@/modules/platform/home-sections';
import { getCategoryTree, listActiveCollections } from '@/modules/catalog/repository';
import HomeSectionsView from '@/components/admin/HomeSectionsView';

/**
 * Flattens the tree into pickable options.
 *
 * Leaves are labelled with their parent — "Training" exists under both Men
 * and Women, and an unqualified option in a dropdown is ambiguous in exactly
 * the way that gets the wrong category onto the home page.
 */
function categoryOptions(
  nodes: Awaited<ReturnType<typeof getCategoryTree>>,
  prefix = ''
): { slug: string; name: string }[] {
  return nodes.flatMap((n) => {
    const name = prefix ? `${prefix} ${n.name}` : n.name;
    return [
      { slug: n.slug, name },
      ...categoryOptions((n.children ?? []) as typeof nodes, name),
    ];
  });
}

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

  const [sections, configured, tree, collections] = await Promise.all([
    listHomeSections({ includeHidden: true }),
    homeSectionsConfigured(),
    getCategoryTree(),
    listActiveCollections(),
  ]);

  return (
    <HomeSectionsView
      initialSections={sections}
      initialConfigured={configured}
      categories={categoryOptions(tree)}
      collections={collections.map((c) => ({ slug: c.slug, title: c.title }))}
    />
  );
}
