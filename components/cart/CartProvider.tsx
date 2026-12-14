'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  useTransition,
} from 'react';
import { ApiError, api, operationKey } from '@/lib/api';
import { useToast } from '@/lib/toast';

/**
 * The cart, as the server sees it.
 *
 * This provider holds no cart arithmetic of its own: it fetches the server's
 * view, sends intents, and replaces its state with whatever comes back. The
 * server owns price, availability and totals, so a stale tab can never show a
 * cart that disagrees with what checkout will actually charge.
 */

export type CartLine = {
  variantId: string;
  productSlug: string;
  productTitle: string;
  sku: string;
  options: Record<string, string>;
  image: { url: string; alt: string } | null;
  quantity: number;
  unitPrice: string;
  compareAtPrice: string | null;
  priceChanged: boolean;
  previousPrice: string | null;
  lineTotal: string;
  currency: string;
  availability: 'ok' | string;
  available: number | null;
  issue: string | null;
};

export type Cart = {
  version: number;
  currency: string;
  totalQuantity: number;
  subtotal: string;
  hasIssues: boolean;
  lines: CartLine[];
};

const EMPTY: Cart = {
  version: 0,
  currency: 'INR',
  totalQuantity: 0,
  subtotal: '0.00',
  hasIssues: false,
  lines: [],
};

type CartApi = {
  cart: Cart;
  /** True only until the first fetch resolves, so the badge does not flash. */
  loading: boolean;
  busy: boolean;
  open: boolean;
  setOpen: (open: boolean) => void;
  add: (variantId: string, quantity?: number, label?: string) => Promise<boolean>;
  setQuantity: (variantId: string, quantity: number) => Promise<void>;
  remove: (variantId: string) => Promise<void>;
  refresh: () => Promise<void>;
};

const CartContext = createContext<CartApi | null>(null);

export function CartProvider({ children }: { children: React.ReactNode }) {
  const [cart, setCart] = useState<Cart>(EMPTY);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState(false);
  const [, startTransition] = useTransition();
  const [busy, setBusy] = useState(false);
  const { toast } = useToast();

  const refresh = useCallback(async () => {
    try {
      setCart(await api.get<Cart>('/cart'));
    } catch {
      // A failed read leaves the last known cart on screen rather than
      // blanking it — an empty bag is a much worse lie than a stale one.
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  /** Shared error handling: the API already writes customer-facing messages
   *  (“Only 6 available…”), so they are surfaced verbatim. */
  const run = useCallback(
    async <T,>(fn: () => Promise<T>): Promise<T | null> => {
      setBusy(true);
      try {
        return await fn();
      } catch (e) {
        toast(e instanceof ApiError ? e.message : 'Something went wrong.', 'error');
        return null;
      } finally {
        setBusy(false);
      }
    },
    [toast]
  );

  const add = useCallback<CartApi['add']>(
    async (variantId, quantity = 1, label) => {
      const next = await run(() =>
        api.post<Cart>('/cart/items', {
          variantId,
          quantity,
          operationKey: operationKey('add'),
        })
      );
      if (!next) return false;
      setCart(next);
      toast(label ? `${label} added to bag` : 'Added to bag');
      startTransition(() => setOpen(true));
      return true;
    },
    [run, toast]
  );

  const setQuantity = useCallback<CartApi['setQuantity']>(
    async (variantId, quantity) => {
      if (quantity < 1) {
        const next = await run(() => api.del<Cart>('/cart/items', { variantId }));
        if (next) setCart(next);
        return;
      }
      const next = await run(() => api.patch<Cart>('/cart/items', { variantId, quantity }));
      if (next) setCart(next);
    },
    [run]
  );

  const remove = useCallback<CartApi['remove']>(
    async (variantId) => {
      const next = await run(() => api.del<Cart>('/cart/items', { variantId }));
      if (next) {
        setCart(next);
        toast('Removed from bag');
      }
    },
    [run, toast]
  );

  const value = useMemo<CartApi>(
    () => ({ cart, loading, busy, open, setOpen, add, setQuantity, remove, refresh }),
    [cart, loading, busy, open, add, setQuantity, remove, refresh]
  );

  return <CartContext.Provider value={value}>{children}</CartContext.Provider>;
}

export function useCart(): CartApi {
  const ctx = useContext(CartContext);
  if (!ctx) throw new Error('useCart must be used inside <CartProvider>');
  return ctx;
}
