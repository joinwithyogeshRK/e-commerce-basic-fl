'use client';

import { useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowLeft, ArrowRight, ImagePlus, Link2, Star, Trash2, Upload } from 'lucide-react';
import { api, ApiError } from '@/lib/api';
import { useMisc } from '@/lib/toast';

/**
 * A product's photographs.
 *
 * ── What this replaces ─────────────────────────────────────────────────────
 * Nothing, which was the problem. The API to add, reorder and remove a
 * product image has existed since the catalogue was built, and no screen
 * ever called it: the only way to give a product a picture was to insert a
 * row by hand. Every photograph in the shop is therefore a file that was
 * committed to `/public` by a developer, and the person running the shop
 * could not add a product without one.
 *
 * ── Why buttons and not drag-and-drop reordering ───────────────────────────
 * Dropping files onto the box is supported, because that is the gesture
 * people already know from everywhere else. Dragging a tile from third place
 * to first is a different matter: it needs a sustained, accurate drag, it is
 * invisible on a touchscreen, and it cannot be done from a keyboard at all.
 * Two arrows always work, say what they do, and can be pressed repeatedly
 * without precision.
 *
 * ── Why the order matters at all ───────────────────────────────────────────
 * The first photograph is the one on the product card, in search, and in the
 * bag. "Main photo" is therefore a real decision about what the shop looks
 * like, so it is one button on the tile rather than a field in a dialog.
 */

export type ManagedImage = {
  id: string;
  url: string;
  alt: string | null;
  isPrimary: boolean;
  position: number;
  /** The variant this photograph is pinned to, if any. */
  variantId: string | null;
};

/**
 * A colour this product comes in, and one variant that wears it.
 *
 * The image column points at a single variant, but a garment in five sizes
 * has five rows per colour and the storefront matches imagery by the colour
 * value rather than the exact row. So the screen offers colours, and sends
 * whichever variant id carries that colour.
 */
export type ColourOption = { value: string; variantId: string; hex: string | null };

export default function ProductImageManager({
  productId,
  images,
  colours,
  canWrite,
  upload,
}: {
  productId: string;
  images: ManagedImage[];
  /** Empty for a product that does not vary by colour. */
  colours: ColourOption[];
  canWrite: boolean;
  /** Whether uploading is configured on this deployment, and why not. */
  upload: { ok: boolean; reason: string };
}) {
  const router = useRouter();
  const { toast } = useMisc();
  const [, startTransition] = useTransition();
  const fileInput = useRef<HTMLInputElement>(null);

  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [urlOpen, setUrlOpen] = useState(false);
  const [url, setUrl] = useState('');

  const refresh = () => startTransition(() => router.refresh());

  /** One place for the failure message, so every action reports the same way. */
  async function run(what: string, work: () => Promise<unknown>) {
    setBusy(true);
    try {
      await work();
      refresh();
    } catch (error) {
      toast(error instanceof ApiError ? error.message : `Could not ${what}.`);
    } finally {
      setBusy(false);
    }
  }

  async function uploadFiles(files: FileList | File[]) {
    const list = Array.from(files);
    if (list.length === 0) return;

    setBusy(true);
    let added = 0;
    const failures: string[] = [];

    // Sequential, not parallel. Each upload ends in a transaction that may
    // promote the first photograph to main, and firing five at once makes
    // which one wins a race rather than the order they were chosen in.
    for (const file of list) {
      const form = new FormData();
      form.append('file', file);
      try {
        await api.upload(`/admin/products/${productId}/images/upload`, form);
        added += 1;
      } catch (error) {
        failures.push(error instanceof ApiError ? error.message : `${file.name} failed to upload.`);
      }
    }

    setBusy(false);
    if (added > 0) {
      toast(added === 1 ? 'Photograph added.' : `${added} photographs added.`);
      refresh();
    }
    // Reported individually: "3 of 5 failed" does not tell anybody which, and
    // the reasons differ — one too large, one the wrong kind of file.
    for (const message of failures) toast(message);
  }

  async function addByUrl() {
    const value = url.trim();
    if (!value) return;
    await run('add that photograph', async () => {
      await api.post(`/admin/products/${productId}/images`, { url: value });
      setUrl('');
      setUrlOpen(false);
      toast('Photograph added.');
    });
  }

  const makeMain = (id: string) =>
    run('change the main photograph', async () => {
      await api.patch(`/admin/products/${productId}/images/${id}`, { isPrimary: true });
      toast('Main photograph changed.');
    });

  const remove = (id: string) =>
    run('remove that photograph', async () => {
      await api.del(`/admin/products/${productId}/images/${id}`);
      toast('Photograph removed.');
    });

  const move = (index: number, by: -1 | 1) => {
    const next = [...images];
    const target = index + by;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target], next[index]];
    return run('reorder the photographs', () =>
      api.post(`/admin/products/${productId}/images/reorder`, { order: next.map((i) => i.id) })
    );
  };

  /**
   * Pins a photograph to a colour, or releases it to the whole product.
   *
   * This is what makes the storefront swap the gallery when a shopper picks
   * Sand — the mechanism was already there and reading
   * `product_images.variant_id`, with nothing in the admin able to set it.
   */
  const assignColour = (id: string, variantId: string | null) =>
    run('change that photograph’s colour', async () => {
      await api.patch(`/admin/products/${productId}/images/${id}`, { variantId });
      toast(variantId ? 'Photograph pinned to that colour.' : 'Photograph shown for all colours.');
    });

  const describe = (id: string, current: string | null) => {
    const value = window.prompt(
      'Describe this photograph for anyone who cannot see it. ' +
        'This is read aloud by screen readers and shown if the image fails to load.',
      current ?? ''
    );
    if (value === null) return;
    return run('save that description', async () => {
      await api.patch(`/admin/products/${productId}/images/${id}`, { alt: value.trim() || null });
      toast('Description saved.');
    });
  };

  return (
    <section className="mt-10">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-[15px] font-medium">Photographs</h2>
          <p className="mt-1 max-w-[60ch] text-[12.5px] text-ink-muted">
            The first one is what customers see on the product card and in search results.
            {colours.length > 0 &&
              ' Pin a photograph to a colour and the gallery switches to it when a shopper picks that colour.'}
          </p>
        </div>
        {images.length > 0 && (
          <p className="text-[12.5px] text-ink-muted">
            {images.length} photograph{images.length === 1 ? '' : 's'}
          </p>
        )}
      </div>

      {images.length > 0 && (
        <ul className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {images.map((image, index) => (
            <li
              key={image.id}
              className="overflow-hidden rounded-2xl border border-line bg-surface"
            >
              <div className="relative aspect-[4/5] bg-ink/5">
                {/* Deliberately a plain <img>: these are arbitrary remote
                    URLs as well as uploads, and next/image would need every
                    future host allow-listed in next.config before an
                    administrator could add a photograph. */}
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={image.url}
                  alt={image.alt ?? ''}
                  className="h-full w-full object-cover"
                  loading="lazy"
                />
                {image.isPrimary && (
                  <span className="absolute left-2 top-2 flex items-center gap-1 rounded-full bg-ink px-2 py-1 text-[10.5px] font-medium text-paper">
                    <Star size={11} /> Main photo
                  </span>
                )}
              </div>

              {canWrite && colours.length > 0 && (
                <div className="border-t border-line px-2 pt-2">
                  <label className="sr-only" htmlFor={`colour-${image.id}`}>
                    Colour for this photograph
                  </label>
                  <select
                    id={`colour-${image.id}`}
                    value={image.variantId ?? ''}
                    disabled={busy}
                    onChange={(e) => void assignColour(image.id, e.target.value || null)}
                    className="w-full rounded-lg border border-line bg-paper px-2 py-1.5 text-[12px] outline-none focus:border-forest"
                  >
                    <option value="">Shown for every colour</option>
                    {colours.map((c) => (
                      <option key={c.variantId} value={c.variantId}>
                        {c.value}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {canWrite && (
                <div className="flex flex-wrap items-center gap-1 p-2">
                  <button
                    onClick={() => move(index, -1)}
                    disabled={busy || index === 0}
                    className="rounded-full p-1.5 text-ink-muted hover:bg-ink/5 hover:text-ink disabled:opacity-30"
                    aria-label="Move earlier"
                    title="Move earlier"
                  >
                    <ArrowLeft size={14} />
                  </button>
                  <button
                    onClick={() => move(index, 1)}
                    disabled={busy || index === images.length - 1}
                    className="rounded-full p-1.5 text-ink-muted hover:bg-ink/5 hover:text-ink disabled:opacity-30"
                    aria-label="Move later"
                    title="Move later"
                  >
                    <ArrowRight size={14} />
                  </button>
                  <button
                    onClick={() => makeMain(image.id)}
                    disabled={busy || image.isPrimary}
                    className="rounded-full p-1.5 text-ink-muted hover:bg-ink/5 hover:text-ink disabled:opacity-30"
                    aria-label="Make this the main photo"
                    title="Make this the main photo"
                  >
                    <Star size={14} />
                  </button>
                  <button
                    onClick={() => describe(image.id, image.alt)}
                    disabled={busy}
                    className={`rounded-full px-2 py-1 text-[11px] hover:bg-ink/5 ${
                      image.alt ? 'text-ink-muted' : 'text-sale'
                    }`}
                    title={image.alt ?? 'No description yet'}
                  >
                    {image.alt ? 'Description' : 'Describe'}
                  </button>
                  <button
                    onClick={() => remove(image.id)}
                    disabled={busy}
                    className="ml-auto rounded-full p-1.5 text-ink-muted hover:bg-sale/10 hover:text-sale disabled:opacity-30"
                    aria-label="Remove this photograph"
                    title="Remove this photograph"
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      {canWrite && (
        <div className="mt-4">
          {upload.ok ? (
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragging(false);
                void uploadFiles(e.dataTransfer.files);
              }}
              className={`rounded-2xl border border-dashed p-8 text-center transition-colors ${
                dragging ? 'border-forest bg-forest/5' : 'border-line'
              }`}
            >
              <ImagePlus size={22} className="mx-auto text-ink-muted" />
              <p className="mt-3 text-[13.5px]">
                Drag photographs here, or{' '}
                <button
                  onClick={() => fileInput.current?.click()}
                  disabled={busy}
                  className="underline underline-offset-2 hover:text-forest disabled:opacity-50"
                >
                  choose files
                </button>
                .
              </p>
              <p className="mt-1.5 text-[12px] text-ink-muted">
                JPEG, PNG, WebP or AVIF · up to 4 MB each
              </p>
              <input
                ref={fileInput}
                type="file"
                accept="image/jpeg,image/png,image/webp,image/avif"
                multiple
                className="hidden"
                onChange={(e) => {
                  if (e.target.files) void uploadFiles(e.target.files);
                  e.target.value = '';
                }}
              />
              {busy && (
                <p className="mt-3 flex items-center justify-center gap-1.5 text-[12.5px] text-ink-muted">
                  <Upload size={13} /> Working…
                </p>
              )}
            </div>
          ) : (
            // Not an error state: adding a photograph by web address has
            // always worked and still does. This explains why the simpler
            // route is unavailable rather than leaving a blank space.
            <p className="rounded-2xl border border-line bg-surface p-4 text-[12.5px] text-ink-muted">
              {upload.reason}
            </p>
          )}

          <div className="mt-3">
            {urlOpen ? (
              <div className="flex flex-wrap items-center gap-2">
                <input
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void addByUrl();
                    }
                  }}
                  placeholder="https://example.com/photograph.jpg"
                  aria-label="Photograph web address"
                  className="min-w-[280px] flex-1 rounded-xl border border-line bg-paper px-3.5 py-2.5 text-[13.5px] outline-none focus:border-forest"
                />
                <button onClick={addByUrl} disabled={busy || !url.trim()} className="btn-primary btn-sm">
                  Add
                </button>
                <button
                  onClick={() => {
                    setUrlOpen(false);
                    setUrl('');
                  }}
                  className="btn-secondary btn-sm"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                onClick={() => setUrlOpen(true)}
                className="inline-flex items-center gap-1.5 text-[12.5px] text-ink-muted hover:text-ink"
              >
                <Link2 size={13} /> Add one from a web address instead
              </button>
            )}
          </div>
        </div>
      )}

      {images.length === 0 && !canWrite && (
        <p className="mt-4 rounded-2xl border border-line bg-surface p-6 text-center text-[13px] text-ink-muted">
          This product has no photographs.
        </p>
      )}
    </section>
  );
}
