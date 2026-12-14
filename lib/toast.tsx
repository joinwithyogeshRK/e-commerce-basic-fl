'use client';

import { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react';

/**
 * Toasts. The whole of the old `lib/store` client state that survived the
 * storefront rebuild — everything else it held (catalogue, orders, outbox) was
 * localStorage make-believe and is gone. This holds no domain state: it
 * announces things that already happened on the server.
 */

type Tone = 'ok' | 'error' | 'info';
type Toast = { id: number; message: string; tone: Tone };

type ToastApi = {
  toast: (message: string, tone?: Tone) => void;
};

const ToastContext = createContext<ToastApi | null>(null);

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = useState<Toast[]>([]);
  const seq = useRef(0);

  const toast = useCallback((message: string, tone: Tone = 'ok') => {
    const id = ++seq.current;
    setItems((prev) => [...prev.slice(-2), { id, message, tone }]);
    setTimeout(() => setItems((prev) => prev.filter((t) => t.id !== id)), 4000);
  }, []);

  const api = useMemo(() => ({ toast }), [toast]);

  return (
    <ToastContext.Provider value={api}>
      {children}
      <div
        className="pointer-events-none fixed inset-x-0 bottom-28 z-[90] flex flex-col items-center gap-2 px-4 sm:bottom-8"
        role="status"
        aria-live="polite"
      >
        {items.map((t) => (
          <div
            key={t.id}
            className={[
              'pointer-events-auto max-w-[min(92vw,26rem)] rounded-full border px-5 py-3 text-[13px] shadow-lift backdrop-blur',
              t.tone === 'error'
                ? 'border-red/60 bg-red/15 text-white'
                : t.tone === 'info'
                  ? 'border-line bg-surface-2/95 text-ink'
                  : 'border-white/15 bg-white text-black',
            ].join(' ')}
          >
            {t.message}
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastApi {
  const ctx = useContext(ToastContext);
  // A toast is never load-bearing: if a component renders outside the provider
  // (a test, a server-rendered island) it should still work, silently.
  return ctx ?? { toast: () => {} };
}

/** Compatibility alias — the admin screens were written against `useMisc()`
 *  and consume only `toast`. Kept so the rebuild did not churn files it was
 *  not otherwise touching. */
export const useMisc = useToast;
