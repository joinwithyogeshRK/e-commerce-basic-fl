import type { Metadata } from 'next';
import { requirePermissionPage } from '@/core/security/guards';
import { PERMISSIONS } from '@/core/security/rbac';
import { can } from '@/core/security/rbac';
import {
  getInventorySummary,
  listInventory,
  listUntrackedVariants,
} from '@/modules/inventory/repository';
import { describePrimaryWarehouse } from '@/modules/inventory/availability';
import { inventoryListQuerySchema } from '@/modules/inventory/validation';
import InventoryView from '@/components/admin/InventoryView';
import type { RawSearchParams } from '@/modules/catalog/page-data';

export const metadata: Metadata = { title: 'Inventory' };
export const dynamic = 'force-dynamic';

/**
 * Inventory operations.
 *
 * Entry needs `INVENTORY_READ`; the stock-changing actions need
 * `INVENTORY_WRITE` and are hidden without it. Hiding is a courtesy — the
 * endpoints enforce the same permission server-side, because a hidden button
 * stops nobody who can use a terminal.
 */
export default async function InventoryPage({
  searchParams,
}: {
  searchParams: Promise<RawSearchParams>;
}) {
  const principal = await requirePermissionPage(PERMISSIONS.INVENTORY_READ, '/admin/inventory');

  const raw = await searchParams;
  const flat: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) if (typeof v === 'string') flat[k] = v;

  const parsed = inventoryListQuerySchema.safeParse(flat);
  const query = parsed.success ? parsed.data : inventoryListQuerySchema.parse({});

  const [summary, page, untracked, warehouse] = await Promise.all([
    getInventorySummary(),
    listInventory(query),
    listUntrackedVariants(25),
    // Non-throwing: a misconfigured warehouse must be visible ON this page,
    // not a 500 that hides the one screen explaining the problem.
    describePrimaryWarehouse(),
  ]);

  return (
    <InventoryView
      summary={summary}
      items={page.items.map((r) => ({ ...r, updatedAt: r.updatedAt?.toISOString() ?? null }))}
      untracked={untracked.map((u) => ({
        ...u,
        options: (u.options ?? {}) as Record<string, string>,
      }))}
      pagination={{ page: page.page, pages: page.pages, total: page.total }}
      filters={{ q: query.q ?? '', lowStock: query.lowStock, sort: query.sort }}
      warehouse={warehouse}
      canWrite={can(principal, PERMISSIONS.INVENTORY_WRITE)}
    />
  );
}
