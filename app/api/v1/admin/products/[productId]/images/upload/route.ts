import { z } from 'zod';
import { route } from '@/core/http/handler';
import { AppError } from '@/core/errors/app-error';
import { PERMISSIONS } from '@/core/security/rbac';
import { POLICIES } from '@/core/security/rate-limit';
import { addProductImage } from '@/modules/catalog/product-service';
import { invalidateProduct } from '@/modules/catalog/cache';
import { productIdParamSchema } from '@/modules/catalog/validation';
import { MAX_UPLOAD_BYTES, putImage } from '@/core/storage/image-store';

export const runtime = 'nodejs';

type Params = z.infer<typeof productIdParamSchema>;

/**
 * Uploads one product photograph.
 *
 * ── Why this is separate from the POST next door ───────────────────────────
 * That route registers a URL that is already hosted somewhere, which is the
 * only thing that was possible before. This one takes the bytes. Both end at
 * `addProductImage`, so a photograph behaves identically afterwards however
 * it arrived.
 *
 * ── Why the body is read by hand ───────────────────────────────────────────
 * `route()` parses JSON when a body schema is declared; declaring none
 * leaves the request untouched so this can read it as multipart form data.
 * Authentication, the MEDIA_WRITE check, rate limiting and error shaping all
 * still come from the wrapper — the only thing done differently here is the
 * decoding.
 *
 * ── On trusting the file ───────────────────────────────────────────────────
 * Nothing about the uploaded file decides anything. Its name is discarded;
 * the stored key is generated. Its declared content type is checked against
 * an allow-list and is what the extension is derived from. Its size is
 * checked against the limit on the server, because a limit enforced only by
 * the file picker is not a limit.
 */
export const POST = route<undefined, undefined, Params>(
  {
    auth: 'required',
    permission: PERMISSIONS.MEDIA_WRITE,
    rateLimit: POLICIES.writeApi,
    schemas: { params: productIdParamSchema },
    status: 201,
  },
  async ({ req, params, principal }) => {
    let form: FormData;
    try {
      form = await req.formData();
    } catch {
      throw AppError.validation('Upload the photograph as a form field named “file”.');
    }

    const file = form.get('file');
    if (!file || typeof file === 'string') {
      throw AppError.validation('No photograph was attached.');
    }

    // Checked before the bytes are read into memory, so an oversized upload
    // is refused rather than buffered.
    if (file.size > MAX_UPLOAD_BYTES) {
      throw AppError.validation(
        `That photograph is ${(file.size / 1024 / 1024).toFixed(1)} MB. The limit is ${MAX_UPLOAD_BYTES / 1024 / 1024} MB — please use a smaller one.`
      );
    }

    const bytes = new Uint8Array(await file.arrayBuffer());
    const stored = await putImage(bytes, file.type, params.productId);

    const altField = form.get('alt');
    const alt = typeof altField === 'string' && altField.trim() ? altField.trim().slice(0, 300) : null;

    const image = await addProductImage(
      params.productId,
      {
        url: stored.url,
        storageKey: stored.storageKey,
        alt,
        width: stored.width,
        height: stored.height,
      },
      principal
    );

    invalidateProduct();

    return {
      id: image.id,
      url: image.url,
      alt: image.alt,
      isPrimary: image.isPrimary,
      position: image.position,
      width: image.width,
      height: image.height,
    };
  }
);
