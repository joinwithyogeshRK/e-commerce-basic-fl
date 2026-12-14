'use client';

import { useCallback, useRef, type ReactNode } from 'react';
import { motion, useMotionValue, useSpring, useTransform } from 'framer-motion';
import { SPRING } from '@/lib/hero-config';

/**
 * A product tile that tilts in 3D toward the cursor and eases back to rest
 * when the pointer leaves. Movement is deliberately small — enough to feel
 * responsive, never enough to read as a gimmick.
 */
export default function TiltCard({
  children,
  strength = 9,
  lift = 6,
  enabled = true,
  className = '',
}: {
  children: ReactNode;
  strength?: number;
  lift?: number;
  enabled?: boolean;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const px = useMotionValue(0);
  const py = useMotionValue(0);
  const hover = useMotionValue(0);

  const sx = useSpring(px, SPRING.tilt);
  const sy = useSpring(py, SPRING.tilt);
  const sh = useSpring(hover, SPRING.tilt);

  const rotateY = useTransform(sx, (v) => v * strength);
  const rotateX = useTransform(sy, (v) => -v * strength);
  const translateZ = useTransform(sh, (v) => v * lift);

  const onMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!enabled || e.pointerType === 'touch') return;
      const el = ref.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      px.set(((e.clientX - r.left) / r.width - 0.5) * 2);
      py.set(((e.clientY - r.top) / r.height - 0.5) * 2);
      hover.set(1);
    },
    [enabled, px, py, hover]
  );

  const onLeave = useCallback(() => {
    px.set(0);
    py.set(0);
    hover.set(0);
  }, [px, py, hover]);

  return (
    <motion.div
      ref={ref}
      onPointerMove={onMove}
      onPointerLeave={onLeave}
      style={{
        rotateX,
        rotateY,
        translateZ,
        transformPerspective: 900,
        transformStyle: 'preserve-3d',
        willChange: 'transform',
      }}
      className={className}
    >
      {children}
    </motion.div>
  );
}
