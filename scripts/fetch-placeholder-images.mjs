/**
 * Downloads placeholder product photography from Unsplash.
 *
 * ── Why this is a script and not a one-off ─────────────────────────────────
 * Because the licence matters and has to be auditable. Every file it writes
 * gets a row in `public/ATTRIBUTION.md` naming the Unsplash id and the
 * photographer, so any image can be traced, re-downloaded at another size, or
 * removed on request. A folder of photographs nobody can account for is a
 * legal problem waiting for the first takedown notice.
 *
 * ── The one filter that matters ────────────────────────────────────────────
 * Unsplash serves two different licences from one search endpoint:
 *
 *   images.unsplash.com/photo-…          Unsplash License — free, commercial
 *                                        use allowed, no attribution required
 *   plus.unsplash.com/premium_photo-…    Unsplash+ — a paid subscription
 *
 * They look identical in search results. Everything below refuses the second
 * kind outright, because shipping one to a client's storefront would be using
 * a photograph this project has not paid for.
 *
 * ── What this script CANNOT do ────────────────────────────────────────────
 * Tell whether a photograph has somebody else's logo in it. The first run of
 * this list returned a New Balance duffel, a North Face jacket, a Kipsta
 * compression top and a football club's match shirt — all free-licence, all
 * unusable, because putting them on ATLASCO product pages is passing off a
 * competitor's goods as your own.
 *
 * So every image it downloads must be looked at before it ships. The queries
 * below are worded for "blank", "plain", "mockup" and "flat lay" precisely
 * because those return unbranded garments; that raises the hit rate, it does
 * not remove the review.
 *
 * Usage:  node scripts/fetch-placeholder-images.mjs
 *         node scripts/fetch-placeholder-images.mjs --dry-run
 */
import { writeFile, mkdir, readFile, access } from 'node:fs/promises';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const OUT_DIR = path.join(ROOT, 'public', 'catalog');
const MANIFEST = path.join(ROOT, 'public', 'catalog', 'manifest.json');
const DRY = process.argv.includes('--dry-run');

/**
 * What to fetch, keyed by the filename it lands at.
 *
 * `query` is the Unsplash search; `pick` is which result to take, because the
 * first hit for "running shorts" is often a landscape of someone running and
 * the third is the garment. Fixed indices keep the download reproducible —
 * re-running this must not silently reshuffle every product's photograph.
 */
const WANTED = [
  // ── Men's ───────────────────────────────────────────────────────────────
  { file: 'm-hoodie-slate', query: 'grey hoodie man', pick: 0 },
  { file: 'm-hoodie-sand', query: 'beige hoodie portrait', pick: 1 },
  { file: 'm-crew-navy', query: 'plain navy sweatshirt mockup', pick: 0 },
  { file: 'm-tee-white', query: 'blank white t-shirt mockup', pick: 0 },
  { file: 'm-tee-black', query: 'blank black t-shirt mockup', pick: 0 },
  { file: 'm-jogger-grey', query: 'folded grey sweatpants flat lay', pick: 0 },
  { file: 'm-short-training', query: 'training shorts athlete', pick: 1 },
  { file: 'm-jacket-shell', query: 'black zip up jacket plain', pick: 1 },
  { file: 'm-jacket-puffer', query: 'puffer jacket man', pick: 1 },
  { file: 'm-vest-training', query: 'tank top gym man', pick: 0 },
  { file: 'm-compression-top', query: 'plain long sleeve shirt mockup', pick: 0 },
  { file: 'm-pant-track', query: 'black trousers streetwear outfit', pick: 2 },

  // ── Women's ─────────────────────────────────────────────────────────────
  { file: 'w-hoodie-oat', query: 'woman hoodie neutral', pick: 0 },
  { file: 'w-crew-grey', query: 'woman sweatshirt grey', pick: 1 },
  { file: 'w-legging-black', query: 'black leggings studio plain', pick: 0 },
  { file: 'w-legging-olive', query: 'woman yoga leggings studio', pick: 0 },
  { file: 'w-bra-support', query: 'sports bra woman', pick: 0 },
  { file: 'w-tee-cropped', query: 'cropped t-shirt woman', pick: 1 },
  { file: 'w-jacket-shell', query: 'woman running jacket', pick: 0 },
  { file: 'w-tank-studio', query: 'tank top woman workout', pick: 2 },
  { file: 'w-pant-studio', query: 'woman studio pants athleisure', pick: 0 },

  // ── Accessories ─────────────────────────────────────────────────────────
  // Gym hardware — gloves, lifting belts, wrist wraps, branded duffels —
  // is almost always photographed with a maker's logo on it, so it is not
  // in this range. A storefront that shows a competitor's mark on its own
  // product page is passing off, and no amount of "it is only a
  // placeholder" survives a client seeing it.
  { file: 'a-cap-black', query: 'plain black cap mockup', pick: 0 },
  { file: 'a-beanie-ribbed', query: 'ribbed beanie hat', pick: 1 },
  { file: 'a-backpack', query: 'black backpack product', pick: 1 },
  { file: 'a-socks-crew', query: 'folded socks plain', pick: 0 },
  { file: 'a-bottle-steel', query: 'steel water bottle', pick: 0 },
  { file: 'a-towel-gym', query: 'folded towel textile', pick: 0 },
  { file: 'a-tote-canvas', query: 'plain canvas tote bag', pick: 0 },
  { file: 'a-scarf-wool', query: 'black wool scarf dark', pick: 0 },

  // ── Lifestyle / editorial ───────────────────────────────────────────────
  { file: 'lifestyle-gym-1', query: 'dark gym interior', pick: 0 },
  { file: 'lifestyle-gym-2', query: 'dumbbell weights gym', pick: 1 },
  { file: 'lifestyle-run-1', query: 'runner city night', pick: 0 },
  { file: 'lifestyle-rail', query: 'clothes on rail store', pick: 0 },
];

const SEARCH = 'https://unsplash.com/napi/search/photos';

/** A free-licence Unsplash photo, or null if the result is Unsplash+. */
function toFreePhoto(result) {
  const raw = result?.urls?.raw ?? '';
  // The only reliable signal: Unsplash+ is served from a different host and
  // its ids carry a `premium_photo-` prefix. Both are checked because either
  // alone has been enough to let one through before.
  if (!raw.startsWith('https://images.unsplash.com/photo-')) return null;
  if (raw.includes('premium_photo-')) return null;

  const slug = raw.split('/').pop()?.split('?')[0] ?? '';
  return {
    unsplashId: result.id,
    photoSlug: slug,
    alt: (result.alt_description ?? '').trim(),
    photographer: result.user?.name ?? 'Unknown',
    photographerUrl: result.user?.links?.html ?? '',
    downloadBase: raw.split('?')[0],
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Unsplash rate-limits this endpoint and answers 429 without a Retry-After.
 * Re-running the script after adding one image used to burn through the
 * remaining budget and come back with half the catalogue missing, which looks
 * exactly like "the search found nothing" and is not.
 */
async function search(query, attempt = 0) {
  const url = `${SEARCH}?query=${encodeURIComponent(query)}&per_page=10&orientation=portrait`;
  const res = await fetch(url, { headers: { accept: 'application/json' } });

  if (res.status === 429 && attempt < 4) {
    const wait = 5000 * 2 ** attempt;
    console.log(`    … rate limited, waiting ${wait / 1000}s`);
    await sleep(wait);
    return search(query, attempt + 1);
  }

  if (!res.ok) throw new Error(`search "${query}" failed: ${res.status}`);
  const body = await res.json();
  const results = body.results ?? [];
  const free = results.map(toFreePhoto).filter(Boolean);
  // Returned, not derived from a page-size assumption: the endpoint does not
  // always honour per_page, and a subtraction against 10 reported nonsense.
  return { free, rejected: results.length - free.length };
}

async function exists(p) {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

async function main() {
  await mkdir(OUT_DIR, { recursive: true });

  const manifest = [];
  const seen = new Set();
  let skipped = 0;
  let premiumRejected = 0;

  for (const want of WANTED) {
    const dest = path.join(OUT_DIR, `${want.file}.jpg`);
    await sleep(700);

    let free;
    try {
      const result = await search(want.query);
      free = result.free;
      premiumRejected += result.rejected;
    } catch (error) {
      console.error(`  ! ${want.file}: ${error.message}`);
      continue;
    }

    // Walk from the requested index so a duplicate falls through to the next
    // usable photo rather than giving two products the same picture.
    const candidate =
      free.slice(want.pick).find((p) => !seen.has(p.photoSlug)) ??
      free.find((p) => !seen.has(p.photoSlug));

    if (!candidate) {
      console.error(`  ! ${want.file}: no free-licence result for "${want.query}"`);
      continue;
    }
    seen.add(candidate.photoSlug);

    manifest.push({
      file: `catalog/${want.file}.jpg`,
      query: want.query,
      ...candidate,
    });

    if (DRY) {
      console.log(`  · ${want.file} ← ${candidate.photoSlug} (${candidate.photographer})`);
      continue;
    }

    if (await exists(dest)) {
      console.log(`  = ${want.file} already present`);
      skipped++;
      continue;
    }

    // 1400px wide at q=80: the storefront's largest rendered size is 1400,
    // and the source JPEGs already in this folder are heavier than they need
    // to be at the same dimensions.
    const url = `${candidate.downloadBase}?w=1400&q=80&fm=jpg&fit=max`;
    const img = await fetch(url);
    if (!img.ok) {
      console.error(`  ! ${want.file}: download ${img.status}`);
      continue;
    }
    await writeFile(dest, Buffer.from(await img.arrayBuffer()));
    console.log(`  ✓ ${want.file}  ${candidate.photographer}`);
  }

  if (!DRY) {
    await writeFile(MANIFEST, `${JSON.stringify(manifest, null, 2)}\n`);
    await appendAttribution(manifest);
  }

  console.log(
    `\n${manifest.length}/${WANTED.length} resolved, ${skipped} already on disk, ` +
      `${premiumRejected} Unsplash+ results refused.`
  );
}

/** Appends a traceable row per image to the attribution file. */
async function appendAttribution(manifest) {
  const file = path.join(ROOT, 'public', 'ATTRIBUTION.md');
  const current = await readFile(file, 'utf8');

  const marker = '<!-- demo-catalogue-images -->';
  const rows = manifest
    .map(
      (m) =>
        `| \`${m.file}\` | \`${m.photoSlug}\` | [${m.photographer}](${m.photographerUrl}) |`
    )
    .join('\n');

  const block = `${marker}

## Demo catalogue photography

Added by \`scripts/fetch-placeholder-images.mjs\`. All Unsplash License
(https://unsplash.com/license) — free for commercial use, no attribution
required. Photographers are credited anyway, and the ids let any image be
re-downloaded or removed on request.

**These are not ATLASCO's garments.** They are stock photographs chosen to
show the storefront with a full catalogue. Replace them with the brand's own
photography before trading.

| File | Unsplash id | Photographer |
|---|---|---|
${rows}
`;

  const next = current.includes(marker)
    ? `${current.split(marker)[0].trimEnd()}\n\n${block}`
    : `${current.trimEnd()}\n\n${block}`;

  await writeFile(file, next);
  console.log(`  → attribution written for ${manifest.length} images`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
