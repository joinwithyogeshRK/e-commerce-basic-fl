/**
 * Moves the catalogue's photographs into Neon Object Storage.
 *
 *   npm run images:migrate            report what would happen, change nothing
 *   npm run images:migrate -- --apply upload and rewrite the rows
 *
 * ── What this is for ───────────────────────────────────────────────────────
 * Every row in `product_images` points at a path under `/catalog/`, served
 * from files committed to `public/`. That is why the shop has pictures and
 * why an operator could never add one: there was no store to add to. This
 * uploads each referenced file to the bucket and repoints the row.
 *
 * ── Why the files stay in `public/` ────────────────────────────────────────
 * Deleting them is a separate decision with its own risk — a missed
 * reference becomes a broken image — and nothing is gained by coupling it to
 * this. They are dead weight in the repository afterwards, not a hazard.
 *
 * ── Why it is safe to run twice ────────────────────────────────────────────
 * A row already pointing at `/api/v1/media/` is skipped. The key is derived
 * from the file's content hash rather than randomly, so re-uploading the
 * same file writes the same object instead of accumulating duplicates. Two
 * rows sharing a file — which thirty-nine distinct URLs across eighty rows
 * guarantees — share one object.
 */
import '@/core/config/load-env';
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { closeDb, getDb } from '@/core/db/client';
import { productImages } from '@/modules/catalog/schema';
import { putObject, publicUrlFor, readBucketConfig } from '@/core/storage/neon-bucket';

const EXT_TYPES: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
};

/**
 * Uploads every image in `public/catalog`, referenced or not, and prints the
 * mapping. Used once to move the hardcoded editorial imagery in
 * `lib/site.ts` — those paths are in source rather than in a table, so they
 * cannot be rewritten by an UPDATE and the mapping has to be applied by
 * hand.
 */
async function uploadEverything(config: NonNullable<ReturnType<typeof readBucketConfig>>) {
  const root = path.join(process.cwd(), 'public', 'catalog');
  const files: string[] = [];

  const walk = async (dir: string) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (EXT_TYPES[path.extname(entry.name).toLowerCase()]) files.push(full);
    }
  };
  await walk(root);

  console.log(`[images] ${files.length} files under public/catalog`);
  const mapping: Record<string, string> = {};

  for (const file of files) {
    const bytes = await readFile(file);
    const extension = path.extname(file).toLowerCase();
    const digest = createHash('sha256').update(bytes).digest('hex').slice(0, 32);
    const key = `catalogue/${digest}${extension}`;
    await putObject(key, new Uint8Array(bytes), EXT_TYPES[extension], config);
    const webPath = `/${path.relative(path.join(process.cwd(), 'public'), file)}`;
    mapping[webPath] = publicUrlFor(key);
  }

  console.log(JSON.stringify(mapping, null, 2));
  console.log(`[images] uploaded ${files.length} files`);
}

async function main() {
  const apply = process.argv.includes('--apply');
  const all = process.argv.includes('--all');
  const config = readBucketConfig();
  if (!config) {
    console.error('[images] no bucket configured — set AWS_ENDPOINT_URL_S3 and its credentials');
    process.exit(1);
  }

  if (all) {
    await uploadEverything(config);
    return;
  }

  const db = getDb();
  const rows = await db
    .select({ id: productImages.id, url: productImages.url, storageKey: productImages.storageKey })
    .from(productImages);

  const local = rows.filter((r) => r.url.startsWith('/') && !r.url.startsWith('/api/'));
  const already = rows.length - local.length;

  console.log(`[images] ${rows.length} rows · ${local.length} to move · ${already} already stored`);
  if (local.length === 0) {
    console.log('[images] nothing to do');
    return;
  }

  // One upload per distinct file, however many rows share it.
  const byPath = new Map<string, typeof local>();
  for (const row of local) {
    const list = byPath.get(row.url) ?? [];
    list.push(row);
    byPath.set(row.url, list);
  }
  console.log(`[images] ${byPath.size} distinct files`);

  if (!apply) {
    for (const [url, group] of byPath) console.log(`  would move ${url}  (${group.length} rows)`);
    console.log('\n[images] reporting only — pass --apply to upload and rewrite');
    return;
  }

  let uploaded = 0;
  let rewritten = 0;
  const failures: string[] = [];

  for (const [url, group] of byPath) {
    const file = path.join(process.cwd(), 'public', url.replace(/^\//, ''));
    const extension = path.extname(url).toLowerCase();
    const contentType = EXT_TYPES[extension];

    if (!contentType) {
      failures.push(`${url} — unknown type ${extension}`);
      continue;
    }

    let bytes: Buffer;
    try {
      bytes = await readFile(file);
    } catch {
      // A row pointing at a file nobody committed. Reported, not fatal: the
      // row is left exactly as it was, and the shop renders as it does now.
      failures.push(`${url} — no such file`);
      continue;
    }

    /*
     * The key is the file's content hash, not a random id.
     *
     * Two rows referencing the same photograph then share one object rather
     * than storing it twice, and a second run of this script overwrites the
     * same key instead of filling the bucket with copies. Still unique per
     * file, so `immutable` caching remains honest.
     */
    const digest = createHash('sha256').update(bytes).digest('hex').slice(0, 32);
    const key = `catalogue/${digest}${extension}`;

    try {
      await putObject(key, new Uint8Array(bytes), contentType, config);
      uploaded += 1;
    } catch (error) {
      failures.push(`${url} — upload failed: ${String(error).slice(0, 80)}`);
      continue;
    }

    for (const row of group) {
      await db
        .update(productImages)
        .set({ url: publicUrlFor(key), storageKey: key, updatedAt: new Date() })
        .where(eq(productImages.id, row.id));
      rewritten += 1;
    }

    console.log(`  moved ${url} -> ${key}  (${group.length} rows)`);
  }

  console.log(`\n[images] uploaded ${uploaded} files, rewrote ${rewritten} rows`);
  if (failures.length > 0) {
    console.log(`[images] ${failures.length} left alone:`);
    for (const f of failures) console.log(`  - ${f}`);
  }
}

main()
  .catch((error) => {
    console.error('[images] failed:', error);
    process.exitCode = 1;
  })
  .finally(() => closeDb());
