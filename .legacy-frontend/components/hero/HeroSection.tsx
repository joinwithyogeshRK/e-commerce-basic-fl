'use client';

import Link from 'next/link';
import { useRef } from 'react';
import { AnimatePresence, motion, useScroll, useTransform } from 'framer-motion';
import { ArrowRight } from 'lucide-react';
import Rating from '@/components/ui/Rating';
import HeroParallax from './HeroParallax';
import FlowingFabric from './FlowingFabric';
import DynamicFashionModel from './DynamicFashionModel';
import DynamicAccessories from './DynamicAccessories';
import DynamicSneakers from './DynamicSneakers';
import { usePrefersReducedMotion, useMediaQuery, useCycle } from '@/lib/hooks';
import { EASE, FABRIC_SETS, HERO_MODELS, MOBILE_FABRIC_COUNT, TIMING } from '@/lib/hero-config';

/**
 * The Atlas & Oak campaign hero.
 *
 * The left column (eyebrow, headline, copy, CTAs, rating) is unchanged from
 * the original design. The right column became a living campaign stage:
 * silk drifting behind an alternating male/female shot, with the accessory
 * and footwear tiles cycling their own colourways beside it.
 */
/**
 * Staged reveal for the stage children — frame first, then the tiles.
 * Under prefers-reduced-motion it degrades to a plain fade with no travel.
 */
const reveal = (y: number, scale: number, motionOk: boolean) => ({
  hidden: motionOk ? { opacity: 0, y, scale } : { opacity: 0 },
  shown: {
    opacity: 1,
    ...(motionOk ? { y: 0, scale: 1 } : {}),
    transition: { duration: motionOk ? 1 : 0.3, ease: EASE.arrive },
  },
});

export default function HeroSection() {
  const sectionRef = useRef<HTMLElement>(null);
  const reduced = usePrefersReducedMotion();
  const isMobile = useMediaQuery('(max-width: 767px)');
  const animate = !reduced;

  // One clock drives both the model and its silk palette.
  const modelIndex = useCycle(HERO_MODELS.length, TIMING.model, animate);
  const activeModel = HERO_MODELS[modelIndex] ?? HERO_MODELS[0];

  const { scrollYProgress } = useScroll({
    target: sectionRef,
    offset: ['start start', 'end start'],
  });

  // Layers leave at different rates — that difference is the parallax.
  const depth = reduced || isMobile ? 0 : 1;
  const fabricY = useTransform(scrollYProgress, [0, 1], [0, -130 * depth]);
  const modelY = useTransform(scrollYProgress, [0, 1], [0, -58 * depth]);
  const modelScale = useTransform(scrollYProgress, [0, 1], [1, 1 + 0.06 * depth]);
  const accessoryY = useTransform(scrollYProgress, [0, 1], [0, -26 * depth]);
  const sneakerY = useTransform(scrollYProgress, [0, 1], [0, -46 * depth]);
  const productOpacity = useTransform(scrollYProgress, [0, 0.55, 1], [1, 1, depth ? 0.15 : 1]);
  const copyY = useTransform(scrollYProgress, [0, 1], [0, 40 * depth]);
  const copyOpacity = useTransform(scrollYProgress, [0, 0.7, 1], [1, 1, depth ? 0.25 : 1]);

  const fabricSet = FABRIC_SETS[activeModel.id];
  const frameFabric = isMobile ? fabricSet.slice(0, MOBILE_FABRIC_COUNT) : fabricSet;

  return (
    <section
      ref={sectionRef}
      className="relative overflow-hidden border-b border-line bg-surface"
    >
      {/* ambient wash behind everything */}
      <div aria-hidden className="pointer-events-none absolute inset-0">
        <div className="absolute -left-[12%] top-[-18%] h-[55%] w-[55%] rounded-full bg-[#efe8dc] blur-3xl" />
        <div className="absolute right-[-10%] top-[20%] h-[62%] w-[52%] rounded-full bg-[#e9e6f0] blur-3xl" />
      </div>

      <HeroParallax
        enabled={!reduced && !isMobile}
        className="shell relative grid items-center gap-10 py-14 lg:grid-cols-2 lg:gap-6 lg:py-20"
      >
        {/* ---------------- copy (unchanged) ---------------- */}
        <motion.div
          style={{ y: copyY, opacity: copyOpacity }}
          initial={animate ? { opacity: 0, y: 22 } : { opacity: 0 }}
          animate={animate ? { opacity: 1, y: 0 } : { opacity: 1 }}
          transition={{ duration: animate ? 0.7 : 0.3, ease: EASE.arrive }}
          className="relative z-10"
        >
          <p className="eyebrow">Autumn / Winter 2026</p>
          <h1 className="mt-4 font-display text-[clamp(2.6rem,6vw,4.4rem)] font-semibold leading-[1.02] tracking-tight">
            Clothes you keep,
            <br />
            not clothes you replace.
          </h1>
          <p className="mt-5 max-w-[460px] text-[15px] leading-relaxed text-ink-muted">
            Heavyweight hoodies, waxed outerwear, silk dresses, leather sneakers and watches
            built to be handed down. Made in limited runs across four ateliers.
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            <Link href="/shop" className="btn-primary">
              Shop the collection <ArrowRight size={15} />
            </Link>
            <Link href="/shop?sale=1" className="btn-secondary">
              See what is on sale
            </Link>
          </div>
          <div className="mt-9 flex items-center gap-5">
            <Rating value={4.8} />
            <span className="text-[13px] text-ink-muted">2,418 verified reviews</span>
          </div>
        </motion.div>

        {/* ---------------- campaign stage ---------------- */}
        <motion.div
          variants={{
            hidden: {},
            shown: { transition: { staggerChildren: animate ? 0.14 : 0, delayChildren: animate ? 0.12 : 0 } },
          }}
          initial="hidden"
          animate="shown"
          className="relative aspect-[1/1.02] w-full sm:aspect-[1/0.92] lg:aspect-[6/5]"
        >
          {/* model frame */}
          <motion.div
            variants={reveal(18, 1.04, animate)}
            className="absolute inset-y-0 left-0 w-[60%] overflow-hidden rounded-[28px] border border-line bg-gradient-to-b from-[#f6f2ec] to-[#e9e3d8] shadow-card sm:w-[61%]"
          >
            <motion.div style={{ y: fabricY }} className="absolute inset-0">
              <AnimatePresence initial={false} mode="sync">
                <motion.div
                  key={activeModel.id}
                  initial={animate ? { opacity: 0 } : false}
                  animate={{
                    opacity: 1,
                    transition: {
                      duration: animate ? TIMING.fabricSwap : 0,
                      delay: animate ? TIMING.fabricSwapDelay : 0,
                      ease: EASE.arrive,
                    },
                  }}
                  exit={{ opacity: 0, transition: { duration: TIMING.fabricSwap * 0.8, ease: EASE.depart } }}
                  className="absolute inset-0"
                >
                  <FlowingFabric
                    layers={frameFabric}
                    animate={animate}
                    sizes="(max-width: 1024px) 45vw, 26vw"
                    priority={modelIndex === 0}
                  />
                </motion.div>
              </AnimatePresence>
            </motion.div>

            <div
              aria-hidden
              className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-1/3 bg-gradient-to-t from-[#e4ded2]/70 to-transparent"
            />

            <DynamicFashionModel
              index={modelIndex}
              animate={animate}
              scrollY={modelY}
              scrollScale={modelScale}
            />
          </motion.div>

          {/* accessories tile */}
          <motion.div variants={reveal(22, 0.96, animate)} className="absolute right-0 top-0 aspect-square w-[37%]">
            <DynamicAccessories animate={animate} scrollY={accessoryY} scrollOpacity={productOpacity} />
          </motion.div>

          {/* footwear tile */}
          <motion.div variants={reveal(26, 0.96, animate)} className="absolute bottom-0 right-0 aspect-square w-[37%]">
            <DynamicSneakers animate={animate} scrollY={sneakerY} scrollOpacity={productOpacity} />
          </motion.div>
        </motion.div>
      </HeroParallax>
    </section>
  );
}
