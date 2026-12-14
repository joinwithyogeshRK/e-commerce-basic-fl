import type { Metadata } from 'next';
import { requirePermissionPage } from '@/core/security/guards';
import { PERMISSIONS } from '@/core/security/rbac';
import { listMovements } from '@/modules/inventory/repository';
import { movementListQuerySchema } from '@/modules/inventory/validation';
import MovementHistoryView from '@/components/admin/MovementHistoryView';
import type { RawSearchParams } from '@/modules/catalog/page-data';

export const metadata: Metadata = { title: 'Inventory history' };
export const dynamic = 'force-dynamic';

/**
 * The movement ledger, read-only.
 *
 * There is no edit or delete control anywhere on this page, and no endpoint
 * behind one. A mistake is corrected by recording a compensating movement,
 * which leaves both the error and the correction visible.
 */
export default async function MovementsPage({
  searchParams,
}: {
  searchParams: Promise<RawSearchParams>;
}) {
  await requirePermissionPage(PERMISSIONS.INVENTORY_READ, '/admin/inventory/movements');

  const raw = await searchParams;
  const flat: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) if (typeof v === 'string' && v) flat[k] = v;

  const parsed = movementListQuerySchema.safeParse(flat);
  const query = parsed.success ? parsed.data : movementListQuerySchema.parse({});
  const page = await listMovements(query);

  return (
    <MovementHistoryView
      items={page.items.map((m) => ({ ...m, createdAt: m.createdAt.toISOString() }))}
      pagination={{ page: page.page, pages: page.pages, total: page.total }}
      filters={{
        sku: query.sku ?? '',
        reason: query.reason ?? '',
        from: query.from ?? '',
        to: query.to ?? '',
        variantId: query.variantId ?? '',
      }}
    />
  );
}
