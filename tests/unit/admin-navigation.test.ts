import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * The admin sidebar must reach every admin screen, and must stay readable.
 *
 * ── What this protects ─────────────────────────────────────────────────────
 * The navigation was reorganised from one flat row of fourteen links into
 * four named groups, and several labels were rewritten out of schema
 * vocabulary ("Inventory" → "Stock", "Audit" → "Activity log"). Both of
 * those are easy to get wrong in the same way: a destination quietly stops
 * being listed, and the page it leads to becomes unreachable without
 * anybody noticing, because nothing errors — the link simply is not there.
 *
 * So the test does not assert the labels. It asserts the far more important
 * property that the set of linked destinations still equals the set of
 * admin screens that exist on disk, in both directions:
 *
 *   • every screen is reachable from the sidebar   (nothing was dropped)
 *   • every sidebar link leads to a real screen    (nothing is a dead end)
 *
 * Routes that only redirect somewhere else are deliberately excluded: they
 * are aliases for a screen that is already listed, and listing them twice
 * would be the bug, not the fix.
 */

const layout = readFileSync('app/admin/layout.tsx', 'utf8');

/** The nav table, parsed out of the layout's DESTINATIONS literal. */
const entries = [...layout.matchAll(/\{\s*href:\s*'([^']+)',\s*label:\s*'([^']+)',\s*group:\s*'([^']+)'/g)].map(
  (m) => ({ href: m[1], label: m[2], group: m[3] }),
);

/**
 * Top-level admin screens on disk.
 *
 * Only the first segment under /admin counts: `/admin/orders/[orderNumber]`
 * is reached by clicking an order, not from the sidebar, and a sidebar entry
 * for it could not be built without inventing an order number.
 */
function screensOnDisk(): string[] {
  const found = ['/admin'];
  for (const name of readdirSync('app/admin', { withFileTypes: true })) {
    if (!name.isDirectory() || name.name.startsWith('[') || name.name.startsWith('(')) continue;
    const page = `app/admin/${name.name}/page.tsx`;
    if (!existsSync(page)) continue;
    // An alias route — it forwards to a screen that is already in the list.
    if (/redirect\(/.test(readFileSync(page, 'utf8'))) continue;
    found.push(`/admin/${name.name}`);
  }
  return found.sort();
}

describe('admin navigation', () => {
  it('parses the destination table', () => {
    expect(entries.length).toBeGreaterThan(10);
  });

  it('lists every admin screen that exists', () => {
    const linked = entries.map((e) => e.href).sort();
    expect(linked).toEqual(screensOnDisk());
  });

  it('has no duplicate destinations', () => {
    const hrefs = entries.map((e) => e.href);
    expect(new Set(hrefs).size).toBe(hrefs.length);
  });

  it('keeps each group short enough to read at a glance', () => {
    const sizes = new Map<string, number>();
    for (const e of entries) sizes.set(e.group, (sizes.get(e.group) ?? 0) + 1);
    // Four or five items is a list you take in; ten is the row this replaced.
    for (const [group, size] of sizes) expect(size, group).toBeLessThanOrEqual(5);
    expect(sizes.size).toBeGreaterThanOrEqual(3);
  });

  it('keeps each group contiguous, so the sidebar renders in the declared order', () => {
    const seen: string[] = [];
    for (const e of entries) {
      if (seen[seen.length - 1] !== e.group) {
        // Returning to a group already left would split it into two headings.
        expect(seen, e.group).not.toContain(e.group);
        seen.push(e.group);
      }
    }
  });

  it('names destinations in shop language, not schema language', () => {
    // Words that name a table or a developer concept rather than the job.
    const jargon = [/^audit$/i, /^inventory$/i, /^users$/i, /^sku/i, /^variants?$/i];
    for (const e of entries) {
      for (const pattern of jargon) {
        expect(pattern.test(e.label), `${e.label} is schema vocabulary`).toBe(false);
      }
    }
  });
});
