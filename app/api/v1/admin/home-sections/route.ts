import { z } from 'zod';
import { route } from '@/core/http/handler';
import { PERMISSIONS } from '@/core/security/rbac';
import { POLICIES } from '@/core/security/rate-limit';
import {
  HOME_SECTION_KINDS,
  createHomeSection,
  homeSectionsConfigured,
  listHomeSections,
  reorderHomeSections,
  seedHomeSections,
  type HomeSectionKind,
} from '@/modules/platform/home-sections';

export const runtime = 'nodejs';

/**
 * The home page's composition.
 *
 * `SETTINGS_WRITE` rather than a new permission: this is store
 * configuration, it already governs the checkout policy and the bundle
 * offer, and inventing a permission means an RBAC migration for no
 * additional safety.
 */

const createSchema = z.object({
  kind: z.enum(HOME_SECTION_KINDS as [HomeSectionKind, ...HomeSectionKind[]]),
  config: z.unknown(),
  isVisible: z.boolean().optional(),
});

const actionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('seed') }),
  z.object({ action: z.literal('reorder'), ids: z.array(z.uuid()).min(1).max(40) }),
]);

type Create = z.infer<typeof createSchema>;
type Action = z.infer<typeof actionSchema>;

export const GET = route(
  {
    auth: 'required',
    permission: PERMISSIONS.SETTINGS_WRITE,
    rateLimit: POLICIES.readApi,
  },
  async () => ({
    // Hidden sections included: an operator cannot turn one back on if the
    // screen does not show it.
    sections: await listHomeSections({ includeHidden: true }),
    configured: await homeSectionsConfigured(),
  })
);

export const POST = route<Create>(
  {
    auth: 'required',
    permission: PERMISSIONS.SETTINGS_WRITE,
    rateLimit: POLICIES.writeApi,
    schemas: { body: createSchema },
    status: 201,
  },
  async ({ body, principal }) => ({
    section: await createHomeSection(body, principal?.userId ?? null),
  })
);

/** Seeding and reordering, both of which act on the list as a whole. */
export const PATCH = route<Action>(
  {
    auth: 'required',
    permission: PERMISSIONS.SETTINGS_WRITE,
    rateLimit: POLICIES.writeApi,
    schemas: { body: actionSchema },
  },
  async ({ body, principal }) => {
    const actor = principal?.userId ?? null;
    const sections =
      body.action === 'seed'
        ? await seedHomeSections(actor)
        : await reorderHomeSections(body.ids, actor);
    return { sections, configured: true };
  }
);
