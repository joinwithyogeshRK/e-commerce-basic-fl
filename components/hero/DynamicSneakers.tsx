'use client';

import Image from 'next/image';
import { AnimatePresence, motion, type MotionValue } from 'framer-motion';
import { useCycle, usePreloadNext } from '@/lib/hooks';
import { useParallaxOffset } from './HeroParallax';
import TiltCard from './TiltCard';
import { HERO_SNEAKERS, TIMING } from '@/lib/hero-config';

/**
 * Cycles the five colourways inside one fixed tile. All five were placed on
 * a shared 640×460 canvas at the same scale, so the shoe never changes size
 * or drifts off centre between slides.
 */
export default function DynamicSneakers({
  animate = true,
  scrollY,
  scrollOpacity,
}: {
  animate?: boolean;
  scrollY?: MotionValue<number>;
  scrollOpacity?: MotionValue<number>;
}) {
  const index = useCycle(HERO_SNEAKERS.length, TIMING.sneaker, animate);
  const item = HERO_SNEAKERS[index];
  const { x, y } = useParallaxOffset(20);

  usePreloadNext(HERO_SNEAKERS.map((s) => s.src), index, animate);

  return (
    <motion.div style={{ x, y, willChange: 'transform' }} className="absolute inset-0">
      <motion.div style={{ y: scrollY, opacity: scrollOpacity }} className="absolute inset-0">
        <TiltCard enabled={animate} strength={8} lift={7} className="h-full w-full">
          <div className="relative h-full w-full overflow-hidden rounded-3xl border border-line bg-gradient-to-br from-[#fbf9f5] to-[#eee8de] shadow-card">
            <div className="absolute left-1/2 top-1/2 h-[80%] w-[80%] -translate-x-1/2 -translate-y-1/2 rounded-full bg-white/70 blur-2xl" />

            <AnimatePresence initial={false} mode="sync">
              <motion.div
                key={item.id}
                initial={animate ? { opacity: 0, scale: 0.9, rotate: 5, x: 14 } : false}
                animate={{ opacity: 1, scale: 1, rotate: 0, x: 0 }}
                exit={{ opacity: 0, scale: 1.04, rotate: -4, x: -14 }}
                transition={{ duration: animate ? TIMING.productTransition : 0, ease: [0.22, 1, 0.36, 1] }}
                className="absolute inset-0"
                style={{ transform: 'translateZ(26px)' }}
              >
                <motion.div
                  animate={animate ? { y: [0, -6, 0], rotate: [0, -1.4, 0] } : undefined}
                  transition={animate ? { duration: 6.4, repeat: Infinity, ease: 'easeInOut' } : undefined}
                  className="relative h-full w-full"
                >
                  <Image
                    src={item.src}
                    alt={item.alt}
                    fill
                    priority={index === 0}
                    sizes="(max-width: 640px) 36vw, (max-width: 1024px) 22vw, 17vw"
                    className="select-none object-contain p-[10%] pb-[28%] drop-shadow-[0_14px_20px_rgba(21,20,15,0.16)]"
                    draggable={false}
                  />
                </motion.div>
              </motion.div>
            </AnimatePresence>

            <div
              aria-hidden
              className="pointer-events-none absolute inset-x-0 bottom-0 z-[5] h-[38%] bg-gradient-to-t from-[#eee8de] via-[#eee8de]/85 to-transparent"
            />

            <div className="absolute inset-x-0 bottom-0 z-10 flex items-end justify-between gap-2 p-3 sm:p-4">
              <AnimatePresence mode="wait">
                <motion.div
                  key={item.id}
                  initial={{ opacity: 0, y: 7 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -5 }}
                  transition={{ duration: 0.4, ease: [0.16, 1, 0.3, 1] }}
                  className="min-w-0"
                >
                  <p className="truncate text-[11.5px] font-medium leading-tight sm:text-[12.5px]">
                    {item.name}
                  </p>
                  <p className="mt-0.5 truncate text-[10.5px] text-ink-muted">{item.meta}</p>
                </motion.div>
              </AnimatePresence>

              <div className="hidden shrink-0 gap-1 sm:flex">
                {HERO_SNEAKERS.map((s, i) => (
                  <span
                    key={s.id}
                    className={`h-1 rounded-full transition-all duration-500 ${
                      i === index ? 'w-3.5 bg-ink/50' : 'w-1 bg-ink/15'
                    }`}
                  />
                ))}
              </div>
            </div>

            <span className="absolute left-3.5 top-3.5 z-10 rounded-full bg-ink/5 px-2 py-0.5 text-[9.5px] font-medium uppercase tracking-wide2 text-ink-muted">
              Footwear
            </span>
          </div>
        </TiltCard>
      </motion.div>
    </motion.div>
  );
}
