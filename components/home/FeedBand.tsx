'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Image from 'next/image';
import { feed as bundledFeed } from '@/lib/site';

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
 * ── Why the list is repeated four times ────────────────────────────────────
 * So the row is always full. Two copies were not enough: reaching the centre
 * needs roughly half a viewport of runway either side, and an earlier version
 * bought that with padding — which meant half a screen of empty black
 * whenever the carousel sat near either end.
 *
 * Four copies with the active tile starting in the middle one means there
 * are always tiles to the left and right, so the row reads as continuous
 * rather than as a strip that has run out. The wrap moves two copies back
 * when it drifts into the last one, landing on an identical frame, so the
 * jump is invisible.
 */

/** How many times the gallery is repeated so the row never runs dry. */
const COPIES = 4;

/** How long a tile holds at the centre, in milliseconds. */
const DWELL = 1100;
/** How long the travel between tiles takes. Matches the CSS transition. */
const TRAVEL = 700;

export default function FeedBand({
  title,
  images,
}: {
  title: string;
  /** The photographs, in order. Falls back to the bundled set when empty. */
  images?: readonly { src: string; alt: string }[];
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  const feed = images && images.length > 0 ? images : bundledFeed;
  const tiles = Array.from({ length: COPIES }, () => feed).flat();

  /** Where the real sequence starts, so there is runway on both sides. */
  const START = feed.length * Math.floor(COPIES / 2);

  const [active, setActive] = useState(START);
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
    // Once it drifts into the last copy, step back two copies. That lands on
    // the identical image with a full row either side, so nothing visibly
    // moves and the runway is restored.
    if (active >= feed.length * (COPIES - 1)) {
      wrapping.current = true;
      centre(active, true);
      const id = window.setTimeout(() => {
        const rewound = active - feed.length * 2;
        setActive(rewound);
        centre(rewound, false);
        wrapping.current = false;
      }, TRAVEL + 120);
      return () => window.clearTimeout(id);
    }
    centre(active, true);
  }, [active, centre, feed.length]);

  // Put the first tile in the middle before the first paint, so the row is
  // never seen scrolled to its own start.
  useEffect(() => {
    centre(START, false);
  }, [centre, START]);

  return (
    <section className="relative isolate overflow-hidden border-b border-line-soft bg-black py-16 lg:py-20">
      <div
        aria-hidden
        className="bloom bloom-amber left-1/2 top-[18%] h-[560px] w-[760px] -translate-x-1/2 opacity-30"
      />
      <div className="above-bloom shell reveal">
        <h2 className="section-title mb-10">{title}</h2>
      </div>

      {/* Both the padding and the gap are structural rather than taste.
          The centred tile grows to 1.5x, and `overflow-x: auto` clips the
          cross axis too, so without vertical room it is sheared off top and
          bottom. The gap is sized off the growth: a 180px tile at 1.5x gains
          45px on each side, so anything tighter than that and the grown tile
          covers the neighbours it is supposed to stand out from.

          No horizontal padding: the repeated copies provide the runway that
          padding used to, without leaving the row half empty. */}
      <div
        ref={trackRef}
        onMouseEnter={pause}
        onMouseLeave={resume}
        onFocusCapture={pause}
        onBlurCapture={resume}
        className="above-bloom no-scrollbar feed-track flex items-center gap-[52px] overflow-x-auto px-0 py-[90px]"
      >
        {tiles.map((f, i) => {
          /**
           * Exactly one copy is announced, and it has to be the copy the
           * carousel actually starts in — not the first in the DOM. Hiding
           * by `i >= feed.length` would have hidden every tile the reader
           * can see, since the row opens in the middle copy.
           */
          const announced = i >= START && i < START + feed.length;
          return (
            <button
              type="button"
              key={`${f.src}-${i}`}
              aria-hidden={!announced}
              tabIndex={announced ? 0 : -1}
              data-active={i === active}
              onClick={() => setActive(i)}
              aria-label={announced ? `Show ${f.alt}` : undefined}
              className="feed-tile relative aspect-[9/16] w-[180px] shrink-0 overflow-hidden rounded-panel bg-surface-2"
            >
              <Image
                src={f.src}
                alt={announced ? f.alt : ''}
                fill
                sizes="(max-width: 640px) 180px, 280px"
                className="object-cover"
              />
            </button>
          );
        })}
      </div>
    </section>
  );
}
