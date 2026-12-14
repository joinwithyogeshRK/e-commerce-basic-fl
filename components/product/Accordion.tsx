'use client';

import { useId, useState } from 'react';
import { Minus, Plus } from 'lucide-react';

/**
 * Disclosure row. Uses a real button with `aria-expanded` and an id-linked
 * panel rather than `<details>`, so the open/close state can be animated and
 * controlled consistently with the rest of the page.
 */
export default function Accordion({
  title,
  children,
  defaultOpen = false,
}: {
  title: string;
  children: React.ReactNode;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const panelId = useId();

  return (
    <div className="border-b border-line">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-controls={panelId}
        className="flex w-full items-center justify-between gap-4 py-4 text-left"
      >
        <span className="font-display text-[16px] font-bold uppercase tracking-[0.03em] text-ink-bright">
          {title}
        </span>
        <span className="shrink-0 text-ink-dim">
          {open ? <Minus size={17} /> : <Plus size={17} />}
        </span>
      </button>

      {open && (
        <div id={panelId} className="pb-5 animate-fade-up">
          {children}
        </div>
      )}
    </div>
  );
}
