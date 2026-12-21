'use client';

import { useCallback, useEffect, useRef } from 'react';
import Image from 'next/image';
import { feed } from '@/lib/site';

/**
 * Closing image band — tall 9:16 tiles that drift past, with whichever tile
 * is nearest the centre standing proud of the rest.
 *
 * ── How the two halves are split ───────────────────────────────────────────
 * The drift is JavaScript and the scaling is not. A rAF loop nudges
 * `scrollLeft`; the growing and shrinking is `animation-timeline: view(inline)`
 * in the stylesheet, so the browser recomputes each tile's scale from its own
 * position in the scrollport. That matters for three reasons: dragging the row
 * by hand scales exactly as the drift does, because both are just scroll
 * position; the scaling keeps working if the loop is paused or never starts;
 * and nothing is measured in JavaScript, so there is no layout thrash per
 * frame.
 *
 * ── Why the list is rendered twice ─────────────────────────────────────────
 * To make the loop seamless. When the scroll passes the end of the first copy
 * the position is rewound by exactly one copy's width, which lands on an
 * identical frame — so there is no visible jump and no clone bookkeeping.
 *
 * It is `aria-hidden` on the second copy: duplicated images are decoration,
 * and a screen reader should hear the gallery once.
 *
 * ── When it does not move ──────────────────────────────────────────────────
 * On hover and on focus within, so a reader can look at something without
 * chasing it; and permanently under `prefers-reduced-motion`, where the row
 * stays a plain horizontal scroller that still works by hand.
 */

/** Pixels per second. Slow enough to read, fast enough to notice. */
const DRIFT = 26;

export default function FeedBand({ title }: { title: string }) {
  const trackRef = useRef<HTMLDivElement>(null);
  const paused = useRef(false);

  const pause = useCallback(() => {
    paused.current = true;
  }, []);
  const resume = useCallback(() => {
    paused.current = false;
  }, []);

  useEffect(() => {
    const el = trackRef.current;
    if (!el) return;

    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    if (reduced.matches) return;

    let frame = 0;
    let last = performance.now();
    /**
     * The position is kept here rather than read back from `scrollLeft`.
     *
     * At this speed a frame advances about 0.4px, and `scrollLeft` rounds on
     * write — so reading it back and adding the delta each frame rounded the
     * increment away every time and the row never moved at all. Accumulating
     * in a float and only writing to the DOM keeps the fraction.
     */
    let pos = el.scrollLeft;

    const step = (now: number) => {
      const dt = Math.min(now - last, 64) / 1000;
      last = now;

      if (!paused.current) {
        // One copy's width. Rewinding by exactly this lands on an identical
        // frame, which is what makes the wrap invisible.
        const half = el.scrollWidth / 2;
        pos += DRIFT * dt;
        if (half > 0 && pos >= half) pos -= half;
        el.scrollLeft = pos;
      } else {
        // Resync after a drag, so resuming carries on from where they left
        // it rather than snapping back to our own stale position.
        pos = el.scrollLeft;
      }

      frame = requestAnimationFrame(step);
    };

    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, []);

  const tiles = [...feed, ...feed];

  return (
    <section className="border-b border-line-soft bg-black py-16 lg:py-20">
      <div className="shell reveal">
        <h2 className="section-title mb-10">{title}</h2>
      </div>

      <div
        ref={trackRef}
        onMouseEnter={pause}
        onMouseLeave={resume}
        onFocusCapture={pause}
        onBlurCapture={resume}
        onPointerDown={pause}
        onPointerUp={resume}
        className="no-scrollbar feed-track flex gap-4 overflow-x-auto px-4 sm:px-8 lg:px-14"
      >
        {tiles.map((f, i) => (
          <div
            key={`${f.src}-${i}`}
            aria-hidden={i >= feed.length}
            className="feed-tile relative aspect-[9/16] w-[205px] shrink-0 overflow-hidden rounded-panel bg-surface-2 lg:w-[250px]"
          >
            <Image
              src={f.src}
              alt={i >= feed.length ? '' : f.alt}
              fill
              sizes="250px"
              className="object-cover"
            />
          </div>
        ))}
      </div>
    </section>
  );
}
