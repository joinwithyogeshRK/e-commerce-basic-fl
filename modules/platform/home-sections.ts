import { asc, eq, sql } from 'drizzle-orm';
import { getDb, type Executor } from '@/core/db/client';
import { log } from '@/core/observability/context';
import { homeSections } from '@/modules/platform/schema';
import {
  DEFAULT_SECTIONS,
  HOME_SECTION_CONFIG,
  type HomeSection,
  type HomeSectionKind,
} from '@/modules/platform/home-sections-meta';

/**
 * Reading and writing the home page's composition.
 *
 * Shapes, labels and the shipped arrangement live in `home-sections-meta`,
 * which this re-exports so server code needs one import and the admin
 * screen can import the meta half without dragging a database driver into
 * the browser.
 */

export * from '@/modules/platform/home-sections-meta';

/* ------------------------------------------------------------------ *
 *  Reads
 * ------------------------------------------------------------------ */

/** Parses one row, or returns null when its config does not fit its kind. */
export function parseSection(row: {
  id: string;
  kind: string;
  position: number;
  isVisible: boolean;
  config: unknown;
}): HomeSection | null {
  const schema = HOME_SECTION_CONFIG[row.kind as HomeSectionKind];
  if (!schema) {
    log().error('home_section.unknown_kind', { id: row.id, kind: row.kind });
    return null;
  }
  const parsed = schema.safeParse(row.config);
  if (!parsed.success) {
    log().error('home_section.malformed_config', {
      id: row.id,
      kind: row.kind,
      issues: parsed.error.issues.length,
    });
    return null;
  }
  return {
    id: row.id,
    kind: row.kind,
    position: row.position,
    isVisible: row.isVisible,
    config: parsed.data,
  } as HomeSection;
}

/**
 * Every section, in drawing order.
 *
 * `includeHidden` is for the admin screen, which must show a hidden section
 * in order to let someone turn it back on. The storefront never passes it.
 */
export async function listHomeSections(
  { includeHidden = false }: { includeHidden?: boolean } = {},
  exec: Executor = getDb()
): Promise<HomeSection[]> {
  const d = exec as ReturnType<typeof getDb>;

  const rows = await d
    .select({
      id: homeSections.id,
      kind: homeSections.kind,
      position: homeSections.position,
      isVisible: homeSections.isVisible,
      config: homeSections.config,
    })
    .from(homeSections)
    .orderBy(asc(homeSections.position));

  if (rows.length === 0) {
    // Nothing configured. The page it shipped with, not a blank page.
    return DEFAULT_SECTIONS.map((s, i) => ({ ...s, id: `default-${i}` }) as HomeSection);
  }

  const parsed = rows.map(parseSection).filter((s): s is HomeSection => s !== null);
  return includeHidden ? parsed : parsed.filter((s) => s.isVisible);
}

/** True when an operator has taken control; false while defaults apply. */
export async function homeSectionsConfigured(exec: Executor = getDb()): Promise<boolean> {
  const d = exec as ReturnType<typeof getDb>;
  const [row] = await d.select({ id: homeSections.id }).from(homeSections).limit(1);
  return Boolean(row);
}

/** Writes the shipped arrangement into the table, so it can be edited. */
export async function seedHomeSections(
  actorUserId: string | null,
  exec: Executor = getDb()
): Promise<HomeSection[]> {
  const d = exec as ReturnType<typeof getDb>;
  await d.delete(homeSections);
  await d.insert(homeSections).values(
    DEFAULT_SECTIONS.map((s) => ({
      kind: s.kind,
      position: s.position,
      isVisible: s.isVisible,
      config: s.config as Record<string, unknown>,
      updatedBy: actorUserId,
    }))
  );
  return listHomeSections({ includeHidden: true }, d);
}

/** Removes one section. */
export async function deleteHomeSection(id: string, exec: Executor = getDb()): Promise<void> {
  const d = exec as ReturnType<typeof getDb>;
  await d.delete(homeSections).where(eq(homeSections.id, id));
}

/* ------------------------------------------------------------------ *
 *  Writes
 * ------------------------------------------------------------------ */

/** Validates a config against the schema for its kind, or throws. */
export function assertConfig(kind: HomeSectionKind, config: unknown) {
  const schema = HOME_SECTION_CONFIG[kind];
  if (!schema) throw new Error(`Unknown section kind: ${kind}`);
  return schema.parse(config);
}

/**
 * Appends a section at the end.
 *
 * The position is `max + 1` rather than `count`, because deleting a section
 * leaves a gap and `count` would then collide with an existing row — which
 * the unique index refuses, so the insert would simply fail.
 */
export async function createHomeSection(
  input: { kind: HomeSectionKind; config: unknown; isVisible?: boolean },
  actorUserId: string | null,
  exec: Executor = getDb()
): Promise<HomeSection> {
  const d = exec as ReturnType<typeof getDb>;
  const config = assertConfig(input.kind, input.config);

  const [{ next }] = await d
    .select({ next: sql<number>`coalesce(max(${homeSections.position}), -1) + 1` })
    .from(homeSections);

  const [row] = await d
    .insert(homeSections)
    .values({
      kind: input.kind,
      position: Number(next),
      isVisible: input.isVisible ?? true,
      config: config as Record<string, unknown>,
      updatedBy: actorUserId,
    })
    .returning({
      id: homeSections.id,
      kind: homeSections.kind,
      position: homeSections.position,
      isVisible: homeSections.isVisible,
      config: homeSections.config,
    });

  const parsed = parseSection(row);
  if (!parsed) throw new Error('Stored section did not parse back.');
  return parsed;
}

/** Changes a section's config and/or visibility. */
export async function updateHomeSection(
  id: string,
  patch: { config?: unknown; isVisible?: boolean },
  actorUserId: string | null,
  exec: Executor = getDb()
): Promise<HomeSection | null> {
  const d = exec as ReturnType<typeof getDb>;

  const [existing] = await d
    .select({ kind: homeSections.kind })
    .from(homeSections)
    .where(eq(homeSections.id, id))
    .limit(1);
  if (!existing) return null;

  const values: Record<string, unknown> = { updatedBy: actorUserId, updatedAt: new Date() };
  if (patch.config !== undefined) {
    values.config = assertConfig(existing.kind as HomeSectionKind, patch.config);
  }
  if (patch.isVisible !== undefined) values.isVisible = patch.isVisible;

  const [row] = await d
    .update(homeSections)
    .set(values)
    .where(eq(homeSections.id, id))
    .returning({
      id: homeSections.id,
      kind: homeSections.kind,
      position: homeSections.position,
      isVisible: homeSections.isVisible,
      config: homeSections.config,
    });

  return row ? parseSection(row) : null;
}

/**
 * Writes a new order for every section.
 *
 * ── Why it moves everything to negatives first ─────────────────────────────
 * `position` is UNIQUE. Writing the new numbers directly collides the moment
 * any section takes a slot another still holds — swapping two adjacent
 * sections collides immediately. Parking every row in a negative range that
 * nothing else uses, then writing the real values, means no intermediate
 * state ever has two rows in one slot.
 *
 * All of it in one transaction, so a failure halfway cannot leave the page
 * in the parked order.
 */
export async function reorderHomeSections(
  orderedIds: string[],
  actorUserId: string | null,
  exec: Executor = getDb()
): Promise<HomeSection[]> {
  const d = exec as ReturnType<typeof getDb>;

  /**
   * Two statements, not two per section.
   *
   * This used to loop and issue an UPDATE per row per pass — 2N round trips,
   * so twelve sections cost twenty-four. Each one is a network hop to a
   * managed Postgres, which is milliseconds at best and far more from
   * somewhere distant; the reorder took over thirty seconds from a laptop in
   * India and timed out its own test.
   *
   * The ordering is sent once as a VALUES list and joined against, so the
   * whole parking pass is one statement and the whole write pass is another.
   */
  const pairs = sql.join(
    orderedIds.map((id, i) => sql`(${id}::uuid, ${i}::int)`),
    sql`, `
  );

  await d.transaction(async (tx) => {
    // Park everything in a negative range nothing else uses. `position` is
    // UNIQUE, so writing the new numbers directly collides the instant two
    // rows want one slot — which swapping two adjacent sections does
    // immediately.
    await tx.execute(sql`
      update ${homeSections} set position = -(v.pos + 1)
      from (values ${pairs}) as v(id, pos)
      where ${homeSections}.id = v.id
    `);

    await tx.execute(sql`
      update ${homeSections}
         set position = v.pos,
             updated_by = ${actorUserId},
             updated_at = now()
      from (values ${pairs}) as v(id, pos)
      where ${homeSections}.id = v.id
    `);
  });

  return listHomeSections({ includeHidden: true }, d);
}
