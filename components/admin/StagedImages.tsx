'use client';

import { useRef, useState } from 'react';
import { ImagePlus, Trash2 } from 'lucide-react';
import { MAX_UPLOAD_BYTES_CLIENT, acceptAttribute } from '@/lib/upload-limits';

/**
 * Photographs chosen before the product they belong to exists.
 *
 * ── Why staging rather than uploading ──────────────────────────────────────
 * A photograph is stored against a product id, and on the New Product screen
 * there is no product yet. The previous answer was to say so and send the
 * operator to the edit screen afterwards — technically honest and, in
 * practice, a product created without pictures, because "come back and
 * finish this" is a step people do not come back for. A blank card in the
 * shop is the result.
 *
 * So the files are held here, in the browser, and uploaded by the form the
 * moment the product has an id. Nothing is written until the product is.
 *
 * ── Why the previews are object URLs ───────────────────────────────────────
 * Reading each file into a base64 data URI to preview it would hold the
 * whole image in memory twice and block on large photographs.
 * `URL.createObjectURL` hands back a pointer; it is revoked when the tile
 * goes away so the blob can be collected.
 */

export type StagedImage = { id: string; file: File; previewUrl: string };

export default function StagedImages({
  staged,
  onChange,
  upload,
  disabled = false,
}: {
  staged: StagedImage[];
  onChange: (next: StagedImage[]) => void;
  /** Whether this deployment can store a file at all, and why not. */
  upload: { ok: boolean; reason: string };
  disabled?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [rejected, setRejected] = useState<string[]>([]);

  function accept(files: FileList | File[]) {
    const refusals: string[] = [];
    const next: StagedImage[] = [];

    for (const file of Array.from(files)) {
      // Checked here only so the operator hears about it now rather than
      // after pressing Create. The server checks again, and the server's
      // check is the one that counts.
      if (file.size > MAX_UPLOAD_BYTES_CLIENT) {
        refusals.push(
          `${file.name} is ${(file.size / 1024 / 1024).toFixed(1)} MB — the limit is ${MAX_UPLOAD_BYTES_CLIENT / 1024 / 1024} MB.`
        );
        continue;
      }
      if (!file.type.startsWith('image/')) {
        refusals.push(`${file.name} is not an image.`);
        continue;
      }
      next.push({
        id: `${file.name}-${file.size}-${file.lastModified}`,
        file,
        previewUrl: URL.createObjectURL(file),
      });
    }

    setRejected(refusals);
    // Same file picked twice is the same photograph, not two.
    const merged = [...staged];
    for (const image of next) {
      if (!merged.some((s) => s.id === image.id)) merged.push(image);
      else URL.revokeObjectURL(image.previewUrl);
    }
    onChange(merged);
  }

  function remove(id: string) {
    const going = staged.find((s) => s.id === id);
    if (going) URL.revokeObjectURL(going.previewUrl);
    onChange(staged.filter((s) => s.id !== id));
  }

  return (
    <section className="mt-8">
      <h2 className="text-[15px] font-medium">Photographs</h2>
      <p className="mt-1 max-w-[62ch] text-[12.5px] text-ink-muted">
        Added when the product is created. The first one becomes the main photograph —
        the one on the product card and in search results. You can reorder them, pin
        one to a colour, or add more on the next screen.
      </p>

      {staged.length > 0 && (
        <ul className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {staged.map((image, index) => (
            <li key={image.id} className="overflow-hidden rounded-2xl border border-line bg-surface">
              <div className="relative aspect-[4/5] bg-ink/5">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={image.previewUrl} alt="" className="h-full w-full object-cover" />
                {index === 0 && (
                  <span className="absolute left-2 top-2 rounded-full bg-ink px-2 py-1 text-[10.5px] font-medium text-paper">
                    Main photo
                  </span>
                )}
              </div>
              <div className="flex items-center justify-between gap-2 p-2">
                <span className="min-w-0 truncate text-[11.5px] text-ink-muted" title={image.file.name}>
                  {image.file.name}
                </span>
                <button
                  type="button"
                  onClick={() => remove(image.id)}
                  disabled={disabled}
                  aria-label={`Remove ${image.file.name}`}
                  className="shrink-0 rounded-full p-1.5 text-ink-muted hover:bg-sale/10 hover:text-sale disabled:opacity-30"
                >
                  <Trash2 size={14} />
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      {!upload.ok ? (
        /*
         * Said before the files are chosen, not after the product is saved.
         *
         * Staging works by uploading once the product has an id — so with no
         * storage configured, every staged photograph fails at exactly the
         * moment the operator thinks they have finished. Offering a drop
         * zone that cannot keep anything is the unkind version of this.
         */
        <p className="mt-4 rounded-2xl border border-line bg-surface p-4 text-[12.5px] text-ink-muted">
          {upload.reason} You can add one by web address on the next screen.
        </p>
      ) : (
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          accept(e.dataTransfer.files);
        }}
        className={`mt-4 rounded-2xl border border-dashed p-8 text-center transition-colors ${
          dragging ? 'border-forest bg-forest/5' : 'border-line'
        }`}
      >
        <ImagePlus size={22} className="mx-auto text-ink-muted" />
        <p className="mt-3 text-[13.5px]">
          Drag photographs here, or{' '}
          <button
            type="button"
            onClick={() => input.current?.click()}
            disabled={disabled}
            className="underline underline-offset-2 hover:text-forest disabled:opacity-50"
          >
            choose files
          </button>
          .
        </p>
        <p className="mt-1.5 text-[12px] text-ink-muted">
          JPEG, PNG, WebP or AVIF · up to {MAX_UPLOAD_BYTES_CLIENT / 1024 / 1024} MB each
        </p>
        <input
          ref={input}
          type="file"
          accept={acceptAttribute}
          multiple
          className="hidden"
          onChange={(e) => {
            if (e.target.files) accept(e.target.files);
            e.target.value = '';
          }}
        />
      </div>
      )}

      {rejected.length > 0 && (
        <ul className="mt-3 space-y-1 rounded-xl border border-sale/30 bg-sale/5 p-3 text-[12.5px] text-sale">
          {rejected.map((r) => (
            <li key={r}>{r}</li>
          ))}
        </ul>
      )}
    </section>
  );
}
