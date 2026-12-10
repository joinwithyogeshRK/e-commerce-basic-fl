'use client';

import Image from 'next/image';
import { motion } from 'framer-motion';
import { useParallaxOffset } from './HeroParallax';
import type { FabricLayer } from '@/lib/hero-config';

/**
 * Silk ribbons drifting behind the model. Each layer loops on its own clock
 * and reacts to the pointer at its own depth, which is what sells the sense
 * of a real campaign set rather than a flat collage.
 *
 * Only transform/opacity are animated, so the whole layer stays on the GPU.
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
      <motion.div
        initial={{ rotate: layer.rotate, scale: 1 }}
        animate={
          animate
            ? {
                rotate: [layer.rotate, layer.rotate + layer.drift.rotate, layer.rotate],
                scale: [1, layer.drift.scale, 1],
                x: [0, layer.drift.x, 0],
                y: [0, layer.drift.y, 0],
              }
            : { rotate: layer.rotate }
        }
        transition={
          animate
            ? {
                duration: layer.duration,
                delay: layer.delay,
                repeat: Infinity,
                ease: 'easeInOut',
                times: [0, 0.5, 1],
              }
            : undefined
        }
        className="relative aspect-[3/2] w-full"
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
      </motion.div>
    </motion.div>
  );
}
