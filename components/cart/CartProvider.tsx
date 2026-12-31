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
import { useSignInGate } from '@/components/auth/SignInGate';
import { applyCartLoad, type CartLoadState, type CartLoadStatus } from './cart-state';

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
  /**
   * True when no read has ever succeeded. `cart` is the EMPTY placeholder,
   * which is NOT the same as a bag the customer emptied — anything rendering
   * "your bag is empty" must check this first.
   */
  failedToLoad: boolean;
  status: CartLoadStatus;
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
  const [load, setLoad] = useState<CartLoadState<Cart>>({ status: 'loading', cart: EMPTY });
  const [open, setOpen] = useState(false);
  const [, startTransition] = useTransition();
  const [busy, setBusy] = useState(false);
  const { toast } = useToast();
  /**
   * The sign-in gate.
   *
   * Adding to a bag is the moment the shop needs to know who it is talking
   * to: the order it becomes needs a name, an address and a phone number
   * for the courier. Rather than collect all of that at the very end from
   * someone who may be anonymous, the bag itself requires an account.
   *
   * Reading and removing are deliberately NOT gated — a visitor who signs
   * in mid-session keeps whatever a previous session left, and refusing to
   * show them their own bag would be strange.
   */
  const gate = useSignInGate();


  const refresh = useCallback(async () => {
    try {
      const cart = await api.get<Cart>('/cart');
      setLoad((prev) => applyCartLoad(prev, { ok: true, cart }));
    } catch {
      // A failed read after a successful one keeps the last known cart — an
      // empty bag is a much worse lie than a stale one. A failed FIRST read
      // has no cart to keep, so it becomes an error state rather than
      // masquerading as an empty bag. See cart-state.ts.
      setLoad((prev) => applyCartLoad(prev, { ok: false }));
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
      // Clerk is still deciding; do nothing rather than send a signed-in
      // shopper to a sign-in page they do not need.
      // Clerk is still deciding; do nothing rather than send a signed-in
      // shopper to a sign-in page they do not need.
      if (!gate.ready) return false;
      // Clerk is not the only door. `ensureSignedIn` checks the phone-code
      // session too, and only now — at the click — so a browsing visitor
      // never pays for the question.
      if (!(await gate.ensureSignedIn())) {
        toast('Sign in to add this to your bag.');
        gate.goToSignIn();
        return false;
      }

      const next = await run(() =>
        api.post<Cart>('/cart/items', {
          variantId,
          quantity,
          operationKey: operationKey('add'),
        })
      );
      if (!next) return false;
      setLoad((prev) => applyCartLoad(prev, { ok: true, cart: next }));
      toast(label ? `${label} added to bag` : 'Added to bag');
      startTransition(() => setOpen(true));
      return true;
    },
    [run, toast, gate]
  );

  const setQuantity = useCallback<CartApi['setQuantity']>(
    async (variantId, quantity) => {
      if (quantity < 1) {
        const next = await run(() => api.del<Cart>('/cart/items', { variantId }));
        if (next) setLoad((prev) => applyCartLoad(prev, { ok: true, cart: next }));
        return;
      }
      const next = await run(() => api.patch<Cart>('/cart/items', { variantId, quantity }));
      if (next) setLoad((prev) => applyCartLoad(prev, { ok: true, cart: next }));
    },
    [run]
  );

  const remove = useCallback<CartApi['remove']>(
    async (variantId) => {
      const next = await run(() => api.del<Cart>('/cart/items', { variantId }));
      if (next) {
        setLoad((prev) => applyCartLoad(prev, { ok: true, cart: next }));
        toast('Removed from bag');
      }
    },
    [run, toast]
  );

  const value = useMemo<CartApi>(
    () => ({
      cart: load.cart,
      loading: load.status === 'loading',
      failedToLoad: load.status === 'error',
      status: load.status,
      busy,
      open,
      setOpen,
      add,
      setQuantity,
      remove,
      refresh,
    }),
    [load, busy, open, add, setQuantity, remove, refresh]
  );

  return <CartContext.Provider value={value}>{children}</CartContext.Provider>;
}

export function useCart(): CartApi {
  const ctx = useContext(CartContext);
  if (!ctx) throw new Error('useCart must be used inside <CartProvider>');
  return ctx;
}
