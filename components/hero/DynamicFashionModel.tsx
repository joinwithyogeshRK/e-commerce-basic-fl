'use client';

import Image from 'next/image';
import type { CSSProperties } from 'react';
import { AnimatePresence, motion, type MotionValue } from 'framer-motion';
import { usePreloadNext } from '@/lib/hooks';
import { useParallaxOffset } from './HeroParallax';
import { EASE, HERO_MODELS, TIMING } from '@/lib/hero-config';

/**
 * Cross-cuts the male and female campaign shots.
 *
 * A straight cross-dissolve of two figures standing in the same box reads as
 * a double exposure — you see two heads at the midpoint. So this is an offset
 * dissolve instead: the outgoing shot accelerates out of frame and defocuses
 * while the incoming one is still invisible, and only arrives once the frame
 * has cleared. The two are never both legible at once.
 *
 * Both files were re-framed so the figure occupies an identical box, which is
 * what lets the cut land without the model jumping. `object-contain` keeps
 * either shot from being stretched.
 */
const BASE_SCALE = 1.06;

export default function DynamicFashionModel({
  index,
  animate = true,
  scrollY,
  scrollScale,
}: {
  index: number;
  animate?: boolean;
  scrollY?: MotionValue<number>;
  scrollScale?: MotionValue<number>;
}) {
  const model = HERO_MODELS[index] ?? HERO_MODELS[0];
  const { x, y } = useParallaxOffset(14);

  usePreloadNext(HERO_MODELS.map((m) => m.src), index, animate);

  // A constant sweep axis keeps the two shots on opposite sides during the
  // hand-off; the vertical component alternates so the cut is never identical.
  const lift = index % 2 === 0 ? 1 : -1;

  return (
    <motion.div style={{ x, y, willChange: 'transform' }} className="absolute inset-0 z-20">
      <motion.div style={{ y: scrollY, scale: scrollScale }} className="absolute inset-0">
        {/* slow breath so the figure is never a frozen plate between cuts */}
        <div
          style={{ '--dur': '11s' } as CSSProperties}
          className={`absolute inset-0 ${animate ? 'ambient-breath' : ''}`}
        >
          <AnimatePresence initial={false} mode="sync">
            <motion.div
              key={model.id}
              initial={
                animate
                  ? { opacity: 0, x: 76, y: 10 * lift, scale: BASE_SCALE * 1.06, filter: 'blur(5px)' }
                  : { scale: BASE_SCALE }
              }
              animate={{
                opacity: 1,
                x: 0,
                y: 0,
                scale: BASE_SCALE,
                filter: 'blur(0px)',
                transition: animate
                  ? {
                      duration: TIMING.modelEnter,
                      delay: TIMING.modelEnterDelay,
                      ease: EASE.arrive,
                      opacity: { duration: 0.6, delay: TIMING.modelEnterDelay, ease: 'easeOut' },
                      filter: { duration: 0.5, delay: TIMING.modelEnterDelay, ease: 'easeOut' },
                    }
                  : { duration: 0 },
              }}
              exit={{
                opacity: 0,
                x: -88,
                y: -8 * lift,
                scale: BASE_SCALE * 0.93,
                filter: 'blur(8px)',
                transition: {
                  duration: TIMING.modelExit,
                  ease: EASE.depart,
                  opacity: { duration: TIMING.modelExitOpacity, ease: EASE.depart },
                },
              }}
              style={{ transformOrigin: 'bottom center' }}
              className="absolute inset-x-0 bottom-[1.5%] top-0"
            >
              <Image
                src={model.src}
                alt={model.alt}
                fill
                priority={index === 0}
                sizes="(max-width: 640px) 60vw, (max-width: 1024px) 42vw, 32vw"
                className="select-none object-contain object-bottom"
                draggable={false}
              />
            </motion.div>
          </AnimatePresence>
        </div>
      </motion.div>

      {/* collection label — leaves early, arrives with the new figure */}
      <div className="pointer-events-none absolute bottom-3.5 left-3.5 z-30 sm:bottom-5 sm:left-5">
        <AnimatePresence mode="wait">
          <motion.div
            key={model.id}
            initial={{ opacity: 0, y: 10, filter: 'blur(4px)' }}
            animate={{
              opacity: 1,
              y: 0,
              filter: 'blur(0px)',
              transition: { duration: 0.55, delay: 0.1, ease: EASE.arrive },
            }}
            exit={{ opacity: 0, y: -8, transition: { duration: 0.28, ease: EASE.depart } }}
            className="rounded-full border border-line/70 bg-paper/80 px-3 py-1.5 backdrop-blur-sm"
          >
            <span className="text-[10px] font-medium uppercase tracking-wide2 text-ink-muted">
              {model.eyebrow}
            </span>
            <span className="ml-2 text-[11px] text-ink-soft">{model.caption}</span>
          </motion.div>
        </AnimatePresence>
      </div>

      <div className="pointer-events-none absolute right-4 top-4 z-30 flex gap-1.5">
        {HERO_MODELS.map((m, i) => (
          <span
            key={m.id}
            className={`h-1 rounded-full transition-all duration-[900ms] ease-out ${
              i === index ? 'w-5 bg-ink/50' : 'w-1.5 bg-ink/20'
            }`}
          />
        ))}
      </div>
    </motion.div>
  );
}
