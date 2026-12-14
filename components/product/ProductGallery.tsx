'use client';

import Image from 'next/image';
import { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';

export type GalleryImage = { id: string; url: string; alt: string | null };

/**
 * Product gallery: one large frame with a thumbnail strip beneath.
 *
 * When a variant carries its own shot, the parent passes its index and the
 * gallery jumps to it — picking a colour should change the picture, which is
 * the whole reason variant imagery exists.
 */
export default function ProductGallery({
  images,
  title,
  activeIndex,
}: {
  images: GalleryImage[];
  title: string;
  activeIndex?: number;
}) {
  const [index, setIndex] = useState(0);

  useEffect(() => {
    if (activeIndex !== undefined && activeIndex >= 0) setIndex(activeIndex);
  }, [activeIndex]);

  if (images.length === 0) {
    return (
      <div className="ratio-product flex items-center justify-center bg-surface-2">
        <span className="font-display text-[13px] uppercase tracking-label text-ink-faint">
          No image
        </span>
      </div>
    );
  }

  const go = (delta: number) =>
    setIndex((i) => (i + delta + images.length) % images.length);

  const current = images[Math.min(index, images.length - 1)];

  return (
    <div>
      <div className="group relative overflow-hidden bg-surface-2">
        <div className="relative aspect-[4/5]">
          <Image
            key={current.id}
            src={current.url}
            alt={current.alt || title}
            fill
            priority
            sizes="(max-width: 1024px) 100vw, 50vw"
            className="object-cover animate-fade-up"
          />
        </div>

        {images.length > 1 && (
          <>
            <button
              type="button"
              onClick={() => go(-1)}
              aria-label="Previous image"
              className="absolute left-3 top-1/2 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full bg-black/55 text-white opacity-0 backdrop-blur transition-opacity hover:bg-black/80 focus-visible:opacity-100 group-hover:opacity-100 max-lg:opacity-100"
            >
              <ChevronLeft size={19} />
            </button>
            <button
              type="button"
              onClick={() => go(1)}
              aria-label="Next image"
              className="absolute right-3 top-1/2 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full bg-black/55 text-white opacity-0 backdrop-blur transition-opacity hover:bg-black/80 focus-visible:opacity-100 group-hover:opacity-100 max-lg:opacity-100"
            >
              <ChevronRight size={19} />
            </button>

            <div className="absolute inset-x-0 bottom-3 flex justify-center gap-1.5">
              {images.map((img, i) => (
                <button
                  key={img.id}
                  type="button"
                  onClick={() => setIndex(i)}
                  aria-label={`Image ${i + 1} of ${images.length}`}
                  aria-current={i === index}
                  className={[
                    'h-1.5 rounded-full transition-all duration-300',
                    i === index ? 'w-6 bg-white' : 'w-1.5 bg-white/45 hover:bg-white/80',
                  ].join(' ')}
                />
              ))}
            </div>
          </>
        )}
      </div>

      {images.length > 1 && (
        <div className="no-scrollbar mt-3 flex gap-2.5 overflow-x-auto">
          {images.map((img, i) => (
            <button
              key={img.id}
              type="button"
              onClick={() => setIndex(i)}
              aria-label={`Show image ${i + 1}`}
              className={[
                'relative aspect-[3/4] w-[68px] shrink-0 overflow-hidden bg-surface-2 transition-all',
                i === index ? 'ring-2 ring-white' : 'opacity-55 hover:opacity-100',
              ].join(' ')}
            >
              <Image src={img.url} alt="" fill sizes="68px" className="object-cover" />
            </button>
          ))}
        </div>
      )}

      <p className="mt-2.5 font-sans text-[11.5px] text-ink-faint">
        {index + 1} of {images.length}
      </p>
    </div>
  );
}
