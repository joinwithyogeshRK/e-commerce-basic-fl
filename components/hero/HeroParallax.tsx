'use client';

import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  type ReactNode,
} from 'react';
import { motion, useMotionValue, useSpring, useTransform, type MotionValue } from 'framer-motion';
import { SPRING } from '@/lib/hero-config';

type ParallaxValue = {
  /** smoothed pointer position, roughly -1 … 1 from the centre of the hero */
  x: MotionValue<number>;
  y: MotionValue<number>;
  enabled: boolean;
};

const ParallaxContext = createContext<ParallaxValue | null>(null);

/**
 * Tracks the pointer across the hero and exposes a spring-smoothed position.
 * Children opt in with `useParallaxOffset(depth)` so each layer can move at
 * its own intensity — the pointer is never followed directly.
 */
export default function HeroParallax({
  children,
  enabled = true,
  className,
}: {
  children: ReactNode;
  enabled?: boolean;
  className?: string;
}) {
  const rawX = useMotionValue(0);
  const rawY = useMotionValue(0);
  const x = useSpring(rawX, SPRING.pointer);
  const y = useSpring(rawY, SPRING.pointer);
  const frame = useRef<number | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  const onPointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!enabled || e.pointerType === 'touch') return;
      const el = ref.current;
      if (!el) return;
      const { left, top, width, height } = el.getBoundingClientRect();
      const nx = ((e.clientX - left) / width - 0.5) * 2;
      const ny = ((e.clientY - top) / height - 0.5) * 2;
      if (frame.current !== null) return;
      frame.current = requestAnimationFrame(() => {
        rawX.set(Math.max(-1, Math.min(1, nx)));
        rawY.set(Math.max(-1, Math.min(1, ny)));
        frame.current = null;
      });
    },
    [enabled, rawX, rawY]
  );

  const onPointerLeave = useCallback(() => {
    rawX.set(0);
    rawY.set(0);
  }, [rawX, rawY]);

  const value = useMemo<ParallaxValue>(() => ({ x, y, enabled }), [x, y, enabled]);

  return (
    <ParallaxContext.Provider value={value}>
      <motion.div
        ref={ref}
        onPointerMove={onPointerMove}
        onPointerLeave={onPointerLeave}
        className={className}
      >
        {children}
      </motion.div>
    </ParallaxContext.Provider>
  );
}

/** Pixel offset for a layer at the given depth. */
export function useParallaxOffset(depth: number) {
  const ctx = useContext(ParallaxContext);
  const fallback = useMotionValue(0);
  const sourceX = ctx?.x ?? fallback;
  const sourceY = ctx?.y ?? fallback;
  const factor = ctx?.enabled ? depth : 0;

  const x = useTransform(sourceX, (v) => v * factor);
  const y = useTransform(sourceY, (v) => v * factor * 0.62);
  return { x, y };
}
