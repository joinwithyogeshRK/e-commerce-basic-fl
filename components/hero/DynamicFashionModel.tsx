'use client';

import Image from 'next/image';
import { AnimatePresence, motion, type MotionValue } from 'framer-motion';
import { usePreloadNext } from '@/lib/hooks';
import { useParallaxOffset } from './HeroParallax';
import { HERO_MODELS, TIMING } from '@/lib/hero-config';

/**
 * Cross-dissolves the male and female campaign shots.
 *
 * Both source files were re-framed so the figure sits in an identical box,
 * which is why the two can dissolve without the model jumping or changing
 * size. The outgoing shot drifts left as the incoming one drifts in from the
 * right, so there is never a hard cut. `object-contain` keeps either shot
 * from being stretched; the uniform scale below just lets the figure fill
 * the clipped frame.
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

  return (
    <motion.div style={{ x, y, willChange: 'transform' }} className="absolute inset-0 z-20">
      <motion.div style={{ y: scrollY, scale: scrollScale }} className="absolute inset-0">
        <AnimatePresence initial={false} mode="sync">
          <motion.div
            key={model.id}
            initial={animate ? { opacity: 0, x: 28, scale: BASE_SCALE * 1.05 } : { scale: BASE_SCALE }}
            animate={{ opacity: 1, x: 0, scale: BASE_SCALE }}
            exit={{ opacity: 0, x: -28, scale: BASE_SCALE * 0.96 }}
            transition={{
              duration: animate ? TIMING.modelTransition : 0,
              ease: [0.22, 1, 0.36, 1],
              opacity: { duration: animate ? TIMING.modelTransition * 0.78 : 0 },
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
      </motion.div>

      {/* collection label — tracks the active shot */}
      <div className="pointer-events-none absolute bottom-3.5 left-3.5 z-30 sm:bottom-5 sm:left-5">
        <AnimatePresence mode="wait">
          <motion.div
            key={model.id}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.5, ease: [0.16, 1, 0.3, 1] }}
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
            className={`h-1 rounded-full transition-all duration-700 ${
              i === index ? 'w-5 bg-ink/50' : 'w-1.5 bg-ink/20'
            }`}
          />
        ))}
      </div>
    </motion.div>
  );
}
