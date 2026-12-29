import { z } from 'zod';
import { route } from '@/core/http/handler';
import { AppError } from '@/core/errors/app-error';
import { PERMISSIONS } from '@/core/security/rbac';
import { POLICIES } from '@/core/security/rate-limit';
import { deleteHomeSection, updateHomeSection } from '@/modules/platform/home-sections';

export const runtime = 'nodejs';

const paramsSchema = z.object({ sectionId: z.uuid() });
const bodySchema = z.object({
  config: z.unknown().optional(),
  isVisible: z.boolean().optional(),
});

type Params = z.infer<typeof paramsSchema>;
type Body = z.infer<typeof bodySchema>;

export const PUT = route<Body, undefined, Params>(
  {
    auth: 'required',
    permission: PERMISSIONS.SETTINGS_WRITE,
    rateLimit: POLICIES.writeApi,
    schemas: { body: bodySchema, params: paramsSchema },
  },
  async ({ body, params, principal }) => {
    const section = await updateHomeSection(params.sectionId, body, principal?.userId ?? null);
    if (!section) throw AppError.notFound('home section');
    return { section };
  }
);

export const DELETE = route<undefined, undefined, Params>(
  {
    auth: 'required',
    permission: PERMISSIONS.SETTINGS_WRITE,
    rateLimit: POLICIES.writeApi,
    schemas: { params: paramsSchema },
  },
  async ({ params }) => {
    await deleteHomeSection(params.sectionId);
    return { deleted: true };
  }
);
