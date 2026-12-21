'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Image from 'next/image';
import { feed } from '@/lib/site';

/**
 * Closing image band — the row advances one tile at a time, and whichever
 * tile reaches the centre holds there while it grows.
 *
 * ── Why this is stepped and not a drift ────────────────────────────────────
 * An earlier version drifted continuously and scaled each tile from its own
 * scroll position. That reads as a conveyor: nothing ever arrives, so nothing
 * is ever the subject. This stops instead — travel, dwell, travel — so each
 * tile gets a beat at full size where it is plainly the thing being looked
 * at.
 *
 * ── Why the scale is a transition, not a scroll-driven animation ───────────
 * Because it has to keep growing while the row is standing still. A
 * `view()` timeline is a function of scroll position, so during the dwell —
 * when scroll position is not changing — it would hold whatever scale it
 * reached and the growth would stop dead. A class plus a transition is
 * independent of scrolling, which is exactly what a hold needs.
 *
 * ── Why the list is rendered twice ─────────────────────────────────────────
 * Centring the first tile again after the last would scroll the whole row
 * backwards in view. With a second copy the sequence keeps moving forwards,
 * and when it reaches the copy it is rewound by exactly one copy's width —
 * landing on an identical frame, so the jump is invisible.
 */

/** How long a tile holds at the centre, in milliseconds. */
const DWELL = 1100;
/** How long the travel between tiles takes. Matches the CSS transition. */
const TRAVEL = 700;

export default function FeedBand({ title }: { title: string }) {
  const trackRef = useRef<HTMLDivElement>(null);
  const tiles = [...feed, ...feed];

  const [active, setActive] = useState(0);
  const paused = useRef(false);
  const wrapping = useRef(false);

  const pause = useCallback(() => {
    paused.current = true;
  }, []);
  const resume = useCallback(() => {
    paused.current = false;
  }, []);

  /** Brings one tile to the middle of the track. */
  const centre = useCallback((index: number, smooth: boolean) => {
    const track = trackRef.current;
    const tile = track?.children[index] as HTMLElement | undefined;
    if (!track || !tile) return;

    const target = tile.offsetLeft - (track.clientWidth - tile.offsetWidth) / 2;
    track.scrollTo({ left: target, behavior: smooth ? 'smooth' : 'auto' });
  }, []);

  // Advance on a timer. Each step is travel plus dwell.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    const id = window.setInterval(() => {
      if (paused.current || wrapping.current) return;
      setActive((i) => i + 1);
    }, TRAVEL + DWELL);

    return () => window.clearInterval(id);
  }, []);

  // Move to whichever tile is active, and handle the seam.
  useEffect(() => {
    if (active >= feed.length) {
      // Let the scroll into the second copy finish, then rewind by one copy.
      // The frame is identical either side, so nothing visibly moves.
      wrapping.current = true;
      centre(active, true);
      const id = window.setTimeout(() => {
        setActive(active - feed.length);
        centre(active - feed.length, false);
        wrapping.current = false;
      }, TRAVEL + 120);
      return () => window.clearTimeout(id);
    }
    centre(active, true);
  }, [active, centre]);

  return (
    <section className="overflow-hidden border-b border-line-soft bg-black py-16 lg:py-20">
      <div className="shell reveal">
        <h2 className="section-title mb-10">{title}</h2>
      </div>

      {/* Both the padding and the gap are structural rather than taste.
          The centred tile grows to 1.5x, and `overflow-x: auto` clips the
          cross axis too, so without vertical room it is sheared off top and
          bottom. The gap is sized off the growth: a 180px tile at 1.5x gains
          45px on each side, so anything tighter than that and the grown tile
          covers the neighbours it is supposed to stand out from. */}
      <div
        ref={trackRef}
        onMouseEnter={pause}
        onMouseLeave={resume}
        onFocusCapture={pause}
        onBlurCapture={resume}
        className="no-scrollbar feed-track flex items-center gap-[52px] overflow-x-auto px-[42vw] py-[90px]"
      >
        {tiles.map((f, i) => (
          <button
            type="button"
            key={`${f.src}-${i}`}
            aria-hidden={i >= feed.length}
            tabIndex={i >= feed.length ? -1 : 0}
            data-active={i === active}
            onClick={() => setActive(i)}
            aria-label={i >= feed.length ? undefined : `Show ${f.alt}`}
            className="feed-tile relative aspect-[9/16] w-[180px] shrink-0 overflow-hidden rounded-panel bg-surface-2"
          >
            <Image
              src={f.src}
              alt={i >= feed.length ? '' : f.alt}
              fill
              sizes="(max-width: 640px) 180px, 280px"
              className="object-cover"
            />
          </button>
        ))}
      </div>
    </section>
  );
}
