'use client';

import Image from 'next/image';
import { motion } from 'framer-motion';
import type { CSSProperties } from 'react';
import { useParallaxOffset } from './HeroParallax';
import type { FabricLayer } from '@/lib/hero-config';

/**
 * Silk drifting behind the model. Each ribbon loops on its own clock and
 * reacts to the pointer at its own depth, which is what reads as a set with
 * real distance in it rather than a flat collage.
 *
 * The drift loop is CSS: this subtree sits under <AnimatePresence
 * initial={false}>, which suppresses mount animations for every descendant,
 * so a JS keyframe loop here silently never starts. CSS also keeps the loop
 * off the main thread. Framer still drives the pointer parallax on the outer
 * element, so the two transforms never fight over one node.
 */
export default function FlowingFabric({
  layers,
  animate = true,
  sizes = '(max-width: 1024px) 50vw, 32vw',
  priority = false,
}: {
  layers: FabricLayer[];
  animate?: boolean;
  sizes?: string;
  priority?: boolean;
}) {
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden">
      {layers.map((layer) => (
        <Ribbon key={layer.id} layer={layer} animate={animate} sizes={sizes} priority={priority} />
      ))}
    </div>
  );
}

function Ribbon({
  layer,
  animate,
  sizes,
  priority,
}: {
  layer: FabricLayer;
  animate: boolean;
  sizes: string;
  priority: boolean;
}) {
  const { x, y } = useParallaxOffset(layer.depth);

  const driftVars = {
    '--silk-r0': `${layer.rotate}deg`,
    '--silk-r1': `${layer.rotate + layer.drift.rotate}deg`,
    '--silk-dx': `${layer.drift.x}px`,
    '--silk-dy': `${layer.drift.y}px`,
    '--silk-ds': layer.drift.scale,
    '--dur': `${layer.duration}s`,
    '--delay': `${-layer.delay}s`,
  } as CSSProperties;

  return (
    <motion.div
      style={{
        x,
        y,
        left: `${layer.left}%`,
        top: `${layer.top}%`,
        width: `${layer.width}%`,
        opacity: layer.opacity,
        filter: `blur(${layer.blur}px)`,
        willChange: 'transform',
      }}
      className="absolute"
    >
      <div
        style={animate ? driftVars : { transform: `rotate(${layer.rotate}deg)` }}
        className={`relative aspect-[3/2] w-full ${animate ? 'ambient-silk' : ''}`}
      >
        <Image
          src={layer.src}
          alt=""
          fill
          sizes={sizes}
          priority={priority}
          loading={priority ? undefined : 'lazy'}
          className="select-none object-contain"
          draggable={false}
        />
      </div>
    </motion.div>
  );
}
