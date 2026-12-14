/**
 * Scrolling band between sections.
 *
 * Purely rhythmic — it carries no claim, so there is nothing here for a
 * customer to act on and it is hidden from assistive tech. The track is
 * duplicated once and translated by exactly -50%, which is what makes the
 * loop seamless rather than jumping at the seam.
 */
export default function Marquee({ items }: { items: string[] }) {
  if (items.length === 0) return null;
  const track = [...items, ...items];

  return (
    <div
      aria-hidden
      className="overflow-hidden border-y border-line bg-black py-3.5 select-none"
    >
      <div className="flex w-max animate-marquee items-center gap-10 motion-reduce:animate-none">
        {track.map((item, i) => (
          <span key={i} className="flex items-center gap-10">
            <span className="whitespace-nowrap font-display text-[14px] font-bold uppercase tracking-[0.18em] text-ink-dim">
              {item}
            </span>
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-red" />
          </span>
        ))}
      </div>
    </div>
  );
}
