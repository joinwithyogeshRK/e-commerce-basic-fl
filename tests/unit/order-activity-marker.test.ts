import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * The activity log marks where the order is NOW, and only that.
 *
 * ── The bug this exists to prevent ─────────────────────────────────────────
 * A customer opened a paid order and the Activity list showed "Awaiting
 * payment" in live amber at the top, with "Confirmed — payment captured;
 * stock committed" greyed out beneath it. The tracker directly above said
 * Confirmed and the summary beside it said paid, so the page contradicted
 * itself twice on the single question that matters most after paying.
 *
 * The cause was a one-character assumption: the marker was placed on
 * `i === 0`, which is only "now" if the list arrives newest-first.
 * `getOrderDetail` orders by `created_at` ASCENDING, so index 0 is the
 * oldest event — the moment the order was placed and nothing had been paid.
 *
 * ── Why this is asserted on the source and the query ───────────────────────
 * Because the defect lives in the agreement between two files: a reader that
 * decides the direction and a component that assumes one. Neither is wrong
 * alone. Rendering the component would test the component against a fixture
 * whose order this test would itself have to choose — which is the
 * assumption under test. So both halves are read directly.
 */

const view = readFileSync('components/account/OrderDetailView.tsx', 'utf8');
const repository = readFileSync('modules/orders/repository.ts', 'utf8');

describe('the order history query', () => {
  it('returns oldest first', () => {
    const block = repository.slice(repository.indexOf('.from(orderStatusHistory)'));
    const orderBy = block.slice(0, block.indexOf('),', block.indexOf('.orderBy(')));
    expect(orderBy).toContain('orderStatusHistory.createdAt');
    // `desc(` anywhere in that clause would flip the list and silently move
    // the marker to the wrong end again.
    expect(orderBy).not.toMatch(/desc\(\s*orderStatusHistory\.createdAt/);
  });

  it('breaks ties deterministically', () => {
    const block = repository.slice(repository.indexOf('.from(orderStatusHistory)'));
    const orderBy = block.slice(0, block.indexOf('),', block.indexOf('.orderBy(')));
    // Two transitions written in one transaction can share a millisecond.
    // Without a second key the planner picks, and the marker moves with it.
    expect(orderBy).toContain('orderStatusHistory.id');
  });
});

describe('the activity list', () => {
  it('marks the last entry as current, not the first', () => {
    expect(view).toContain('const isCurrent = i === order.history.length - 1');
    expect(view).toMatch(/isCurrent \? 'bg-amber' : 'bg-line-bright'/);
  });

  it('no longer highlights index zero', () => {
    expect(view).not.toMatch(/i === 0 \? 'bg-amber'/);
  });

  it('highlights exactly one entry', () => {
    // Two amber dots would be as confusing as the wrong one.
    const amber = view.match(/bg-amber/g) ?? [];
    const inActivity = view
      .slice(view.indexOf('{order.history.map'), view.indexOf('</ol>'))
      .match(/bg-amber/g) ?? [];
    expect(inActivity).toHaveLength(1);
    expect(amber.length).toBeGreaterThanOrEqual(1);
  });
});
