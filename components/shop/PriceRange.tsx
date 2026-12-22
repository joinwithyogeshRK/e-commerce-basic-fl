'use client';

import { useEffect, useState } from 'react';

/**
 * Two-handle price range, with the From / To boxes the reference pairs it
 * with.
 *
 * ── Why two stacked native sliders ─────────────────────────────────────────
 * `<input type="range">` has one handle. A two-handle control is built from
 * two of them overlaid, which keeps real keyboard support, real screen-reader
 * announcements and the platform's own touch targets — all of which a
 * div-and-pointer-events reimplementation has to rebuild and usually gets
 * wrong. The cost is that only one can receive pointer events at a time;
 * `pointer-events: none` on the track and `auto` on the thumbs is what lets
 * both handles stay grabbable.
 *
 * ── Why editing a box does not filter on every keystroke ───────────────────
 * Typing "1899" passes through 1, 18 and 189. Filtering on each would fire
 * three server round trips and briefly show a grid of nothing under ₹2. The
 * boxes commit on blur or Enter; the sliders commit when released.
 *
 * ── Why the bounds come from the catalogue ─────────────────────────────────
 * The floor and ceiling are the cheapest and dearest products that exist, so
 * the track always spans something real. A hardcoded 0–10,000 would leave
 * dead track on both ends, and would start lying the moment anything is
 * priced outside it.
 */

/** Minor units in, rupees out, with no fractional noise on the handles. */
const toMajor = (minor: number) => Math.round(minor / 100);

export default function PriceRange({
  floor,
  ceiling,
  from,
  to,
  onCommit,
}: {
  /** Catalogue bounds, in minor units. */
  floor: number;
  ceiling: number;
  /** Current selection in major units, or null for "unset". */
  from: number | null;
  to: number | null;
  /** Both ends, in major units. Null means remove that bound. */
  onCommit: (from: number | null, to: number | null) => void;
}) {
  const lo = toMajor(floor);
  const hi = toMajor(ceiling);

  // Local state so dragging is smooth; the URL only learns on release.
  const [a, setA] = useState(from ?? lo);
  const [b, setB] = useState(to ?? hi);

  // The grid can also be filtered from elsewhere — a cleared filter, a back
  // button — and the handles have to follow the URL when that happens.
  useEffect(() => {
    setA(from ?? lo);
    setB(to ?? hi);
  }, [from, to, lo, hi]);

  // A catalogue with one price, or none, has no range to drag.
  if (hi <= lo) return null;

  const clamp = (n: number) => Math.min(hi, Math.max(lo, n));

  /** Hands back nulls at the extremes so an untouched slider adds no filter. */
  const commit = (nextA: number, nextB: number) => {
    const low = Math.min(nextA, nextB);
    const high = Math.max(nextA, nextB);
    onCommit(low <= lo ? null : low, high >= hi ? null : high);
  };

  const pct = (n: number) => ((n - lo) / (hi - lo)) * 100;
  const left = Math.min(pct(a), pct(b));
  const width = Math.abs(pct(b) - pct(a));

  return (
    <div>
      <div className="relative mt-5 h-5">
        {/* Track */}
        <span
          aria-hidden
          className="absolute inset-x-0 top-1/2 h-[3px] -translate-y-1/2 rounded-pill bg-line-bright"
        />
        {/* Selected span */}
        <span
          aria-hidden
          className="absolute top-1/2 h-[3px] -translate-y-1/2 rounded-pill bg-white"
          style={{ left: `${left}%`, width: `${width}%` }}
        />
        <input
          type="range"
          min={lo}
          max={hi}
          value={a}
          aria-label="Lowest price"
          onChange={(e) => setA(clamp(Number(e.target.value)))}
          onMouseUp={() => commit(a, b)}
          onTouchEnd={() => commit(a, b)}
          onKeyUp={() => commit(a, b)}
          className="range-thumb absolute inset-x-0 top-0 h-5 w-full"
        />
        <input
          type="range"
          min={lo}
          max={hi}
          value={b}
          aria-label="Highest price"
          onChange={(e) => setB(clamp(Number(e.target.value)))}
          onMouseUp={() => commit(a, b)}
          onTouchEnd={() => commit(a, b)}
          onKeyUp={() => commit(a, b)}
          className="range-thumb absolute inset-x-0 top-0 h-5 w-full"
        />
      </div>

      <div className="mt-5 grid grid-cols-2 gap-3">
        <Box
          label="From"
          value={a}
          min={lo}
          max={hi}
          onCommit={(n) => {
            setA(n);
            commit(n, b);
          }}
        />
        <Box
          label="To"
          value={b}
          min={lo}
          max={hi}
          onCommit={(n) => {
            setB(n);
            commit(a, n);
          }}
        />
      </div>
    </div>
  );
}

function Box({
  label,
  value,
  min,
  max,
  onCommit,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  onCommit: (n: number) => void;
}) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);

  const commit = () => {
    const n = Number(draft.replace(/[^0-9]/g, ''));
    // An unparseable or out-of-range entry snaps back to where it was rather
    // than filtering to nothing on a typo.
    if (!Number.isFinite(n) || draft.trim() === '') {
      setDraft(String(value));
      return;
    }
    const clamped = Math.min(max, Math.max(min, n));
    setDraft(String(clamped));
    onCommit(clamped);
  };

  return (
    <label className="block">
      <span className="mb-1.5 block font-sans text-[13px] text-ink-dim">{label}</span>
      <span className="flex items-center gap-1 rounded-card border border-line-bright bg-transparent px-3 py-2.5 focus-within:border-white">
        <span aria-hidden className="font-sans text-[13px] text-ink-dim">
          ₹
        </span>
        <input
          type="text"
          inputMode="numeric"
          value={draft}
          aria-label={`${label} price`}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              commit();
            }
          }}
          className="w-full bg-transparent font-sans text-[14px] tabular-nums text-ink-bright outline-none"
        />
      </span>
    </label>
  );
}
