'use client';

import Image from 'next/image';
import type { CSSProperties } from 'react';
import { AnimatePresence, motion, type MotionValue } from 'framer-motion';
import { useCycle, usePreloadNext } from '@/lib/hooks';
import { useParallaxOffset } from './HeroParallax';
import TiltCard from './TiltCard';
import { EASE, HERO_ACCESSORIES, TIMING } from '@/lib/hero-config';

/**
 * Cycles the watch, rings and bracelets inside a single fixed tile.
 *
 * Every accessory was normalised onto the same 520×520 canvas at a scale
 * chosen per category, so a ring reads smaller than the chronograph without
 * any of them being stretched or jumping position between slides.
 */
export default function DynamicAccessories({
  animate = true,
  scrollY,
  scrollOpacity,
}: {
  animate?: boolean;
  scrollY?: MotionValue<number>;
  scrollOpacity?: MotionValue<number>;
}) {
  const index = useCycle(HERO_ACCESSORIES.length, TIMING.accessory, animate);
  const item = HERO_ACCESSORIES[index];
  const { x, y } = useParallaxOffset(26);

  usePreloadNext(HERO_ACCESSORIES.map((a) => a.src), index, animate);

  return (
    <motion.div style={{ x, y, willChange: 'transform' }} className="absolute inset-0">
      <motion.div style={{ y: scrollY, opacity: scrollOpacity }} className="absolute inset-0">
        <TiltCard enabled={animate} strength={10} lift={8} className="h-full w-full">
          <div className="group relative h-full w-full overflow-hidden rounded-3xl border border-line bg-gradient-to-br from-[#fbf9f5] to-[#efe9df] shadow-card">
            <div className="absolute left-1/2 top-1/2 h-[78%] w-[78%] -translate-x-1/2 -translate-y-1/2 rounded-full bg-white/70 blur-2xl" />

            <AnimatePresence initial={false} mode="sync">
              <motion.div
                key={item.id}
                initial={animate ? { opacity: 0, scale: 0.82, rotate: -9, filter: 'blur(6px)' } : false}
                animate={{
                  opacity: 1,
                  scale: 1,
                  rotate: 0,
                  filter: 'blur(0px)',
                  transition: animate
                    ? {
                        duration: TIMING.productEnter,
                        delay: TIMING.productEnterDelay,
                        ease: EASE.arrive,
                      }
                    : { duration: 0 },
                }}
                exit={{
                  opacity: 0,
                  scale: 1.12,
                  rotate: 7,
                  filter: 'blur(5px)',
                  transition: { duration: TIMING.productExit, ease: EASE.depart },
                }}
                className="absolute inset-0"
                style={{ transform: 'translateZ(28px)' }}
              >
                <div
                  style={{ '--float-y': '-13px', '--float-r': '2.4deg', '--dur': '4.6s' } as CSSProperties}
                  className={`relative h-full w-full ${animate ? 'ambient-float' : ''}`}
                >
                  <Image
                    src={item.src}
                    alt={item.alt}
                    fill
                    priority={index === 0}
                    sizes="(max-width: 640px) 36vw, (max-width: 1024px) 22vw, 17vw"
                    className="select-none object-contain p-[16%] pb-[30%] drop-shadow-[0_14px_22px_rgba(21,20,15,0.16)]"
                    draggable={false}
                  />
                </div>
              </motion.div>
            </AnimatePresence>

            <div
              aria-hidden
              className="pointer-events-none absolute inset-x-0 bottom-0 z-[5] h-[38%] bg-gradient-to-t from-[#efe9df] via-[#efe9df]/85 to-transparent"
            />

            <div className="absolute inset-x-0 bottom-0 z-10 p-3 sm:p-4">
              <AnimatePresence mode="wait">
                <motion.div
                  key={item.id}
                  initial={{ opacity: 0, y: 9 }}
                  animate={{ opacity: 1, y: 0, transition: { duration: 0.45, delay: 0.18, ease: EASE.arrive } }}
                  exit={{ opacity: 0, y: -6, transition: { duration: 0.22, ease: EASE.depart } }}
                >
                  <p className="truncate text-[11.5px] font-medium leading-tight sm:text-[12.5px]">
                    {item.name}
                  </p>
                  <p className="mt-0.5 truncate text-[10.5px] text-ink-muted">{item.meta}</p>
                </motion.div>
              </AnimatePresence>
            </div>

            <span className="absolute left-3.5 top-3.5 z-10 rounded-full bg-ink/5 px-2 py-0.5 text-[9.5px] font-medium uppercase tracking-wide2 text-ink-muted">
              Accessories
            </span>
          </div>
        </TiltCard>
      </motion.div>
    </motion.div>
  );
}
