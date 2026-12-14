'use client';

import { useEffect, useState } from 'react';

export function usePrefersReducedMotion() {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setReduced(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);
  return reduced;
}

export function useMediaQuery(query: string) {
  const [matches, setMatches] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const update = () => setMatches(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, [query]);
  return matches;
}

/**
 * Index that advances on an interval. Pauses when the tab is hidden so we
 * never burn frames in the background, and resets its timer cleanly.
 */
export function useCycle(length: number, intervalMs: number, enabled = true) {
  const [index, setIndex] = useState(0);

  useEffect(() => {
    if (!enabled || length <= 1) return;

    let id = 0;
    const tick = () => setIndex((i) => (i + 1) % length);
    const start = () => {
      window.clearInterval(id);
      id = window.setInterval(tick, intervalMs);
    };
    const onVisibility = () => {
      if (document.hidden) window.clearInterval(id);
      else start();
    };

    start();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [length, intervalMs, enabled]);

  useEffect(() => {
    if (index >= length) setIndex(0);
  }, [index, length]);

  return index;
}

/** Warms the next image in a cycle so a crossfade never shows a blank frame. */
export function usePreloadNext(sources: string[], index: number, enabled = true) {
  useEffect(() => {
    if (!enabled || sources.length < 2) return;
    const next = sources[(index + 1) % sources.length];
    if (!next) return;
    const img = new window.Image();
    img.decoding = 'async';
    img.src = next;
  }, [sources, index, enabled]);
}
