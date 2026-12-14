'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { coupons, seedProducts, TAX_RATE } from './seed';
import type { CartLine, MailMessage, Order, OrderStatus, Product } from './types';

/* ------------------------------------------------------------------ */
/*  localStorage-backed state (hydration safe: seed first, load after)  */
/* ------------------------------------------------------------------ */

const PREFIX = 'ao:';

function usePersisted<T>(key: string, initial: T) {
  const [value, setValue] = useState<T>(initial);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(PREFIX + key);
      if (raw) setValue(JSON.parse(raw) as T);
    } catch {
      /* corrupted or unavailable storage — fall back to the seed */
    }
    setReady(true);
  }, [key]);

  useEffect(() => {
    if (!ready) return;
    try {
      window.localStorage.setItem(PREFIX + key, JSON.stringify(value));
    } catch {
      /* quota exceeded — the demo still works in memory */
    }
  }, [key, value, ready]);

  return [value, setValue, ready] as const;
}

/* ------------------------------------------------------------------ */
/*  Catalog                                                            */
/* ------------------------------------------------------------------ */

type CatalogCtx = {
  products: Product[];
  ready: boolean;
  byId: (id: string) => Product | undefined;
  bySlug: (slug: string) => Product | undefined;
  create: (p: Product) => void;
  update: (id: string, patch: Partial<Product>) => void;
  remove: (id: string) => void;
  resetToSeed: () => void;
};

const CatalogContext = createContext<CatalogCtx | null>(null);

function CatalogProvider({ children }: { children: ReactNode }) {
  const [products, setProducts, ready] = usePersisted<Product[]>('catalog', seedProducts);

  const value = useMemo<CatalogCtx>(
    () => ({
      products,
      ready,
      byId: (id) => products.find((p) => p.id === id),
      bySlug: (slug) => products.find((p) => p.slug === slug),
      create: (p) => setProducts((prev) => [p, ...prev]),
      update: (id, patch) =>
        setProducts((prev) => prev.map((p) => (p.id === id ? { ...p, ...patch } : p))),
      remove: (id) => setProducts((prev) => prev.filter((p) => p.id !== id)),
      resetToSeed: () => setProducts(seedProducts),
    }),
    [products, ready, setProducts]
  );

  return <CatalogContext.Provider value={value}>{children}</CatalogContext.Provider>;
}

export function useCatalog() {
  const ctx = useContext(CatalogContext);
  if (!ctx) throw new Error('useCatalog must be used within <StoreProvider>');
  return ctx;
}

/* ------------------------------------------------------------------ */
/*  Cart                                                               */
/* ------------------------------------------------------------------ */

export type Totals = {
  subtotal: number;
  discount: number;
  shipping: number;
  tax: number;
  total: number;
};

/** Shape returned by GET /api/v1/cart. */
export type ServerCart = {
  version: number;
  currency: string;
  totalQuantity: number;
  subtotal: string;
  hasIssues: boolean;
  lines: {
    variantId: string;
    productSlug: string;
    productTitle: string;
    sku: string;
    options: Record<string, string>;
    image: { url: string; alt: string | null } | null;
    quantity: number;
    unitPrice: string;
    compareAtPrice: string | null;
    priceChanged: boolean;
    previousPrice: string | null;
    lineTotal: string;
    currency: string;
    availability: 'ok' | 'limited' | 'out_of_stock' | 'unavailable';
    available: number | null;
    issue: string | null;
  }[];
};

type CartCtx = {
  lines: CartLine[];
  count: number;
  subtotal: number;
  currency: string;
  loading: boolean;
  error: string | null;
  hasIssues: boolean;
  refresh: () => Promise<boolean>;
  coupon: string | null;
  couponError: string | null;
  drawerOpen: boolean;
  setDrawerOpen: (v: boolean) => void;
  add: (
    p: Product,
    opts?: {
      color?: string;
      size?: string;
      qty?: number;
      silent?: boolean;
      /**
       * The resolved catalogue variant. When supplied it is authoritative:
       * price, SKU and the cart key all come from it, so two straps of the
       * same watch are two distinct lines at their own prices.
       */
      variant?: {
        id: string;
        sku: string;
        /** Major units, already converted for display. */
        price: number;
        options: Record<string, string>;
        optionLabel: string;
        image?: string | null;
      };
    }
  ) => Promise<boolean>;
  remove: (key: string) => Promise<boolean>;
  setQty: (key: string, qty: number) => Promise<boolean>;
  clear: () => Promise<boolean>;
  applyCoupon: (code: string) => boolean;
  clearCoupon: () => void;
  totals: (shippingPrice: number) => Totals;
};

/**
 * A key identifying one logical customer action.
 *
 * `crypto.randomUUID` where available; the fallback is only for very old
 * browsers and still carries enough entropy that two actions will not
 * collide. The server binds whatever arrives to the owner, so a predictable
 * value could not be used to reach another shopper's cart in any case.
 */
function newOperationKey(): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  if (uuid) return uuid;
  return `op-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

const CartContext = createContext<CartCtx | null>(null);

/**
 * Cart state, backed by the server.
 *
 * The previous implementation kept lines in localStorage. That made the
 * browser the source of truth for what a customer intended to buy: it did
 * not survive a device change, and nothing on the server could validate it.
 * This provider now holds a cached copy of the server cart and re-reads it
 * after every mutation, so availability, pricing and ownership are decided
 * where they can be enforced.
 *
 * The hook's shape is unchanged, so every existing consumer — the header
 * count, the drawer, the cart page, checkout — keeps working.
 */
function CartProvider({ children }: { children: ReactNode }) {
  const [lines, setLines] = useState<CartLine[]>([]);
  const [currency, setCurrency] = useState('INR');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);

  // Coupon state is checkout's, not the cart's, and is out of scope here.
  const [coupon, setCoupon] = usePersisted<string | null>('coupon', null);
  const [couponError, setCouponError] = useState<string | null>(null);

  const subtotal = useMemo(() => lines.reduce((n, l) => n + l.price * l.qty, 0), [lines]);

  /** Maps the server view onto the shape existing components already read. */
  const applyServerCart = useCallback((payload: ServerCart) => {
    setCurrency(payload.currency ?? 'INR');
    setLines(
      payload.lines.map((l) => ({
        key: l.variantId,
        productId: l.variantId,
        name: l.productTitle,
        slug: l.productSlug,
        image: l.image?.url ?? '',
        price: Number(l.unitPrice),
        // Legacy display fields, kept so older markup renders.
        color: l.options.color ?? l.options.colour ?? '',
        size: l.options.size ?? '',
        qty: l.quantity,
        variantId: l.variantId,
        sku: l.sku,
        options: l.options,
        optionLabel: Object.values(l.options).join(' · '),
        unavailable: l.availability !== 'ok',
        issue: l.issue,
        available: l.available,
        compareAt: l.compareAtPrice ? Number(l.compareAtPrice) : undefined,
        priceChanged: l.priceChanged,
        previousPrice: l.previousPrice ? Number(l.previousPrice) : undefined,
        currency: l.currency,
      }))
    );
  }, []);

  const request = useCallback(
    async (path: string, init?: RequestInit, retries = 1): Promise<boolean> => {
      setError(null);
      try {
        const res = await fetch(path, {
          ...init,
          headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
        });
        const payload = await res.json().catch(() => null);

        if (!res.ok) {
          setError(payload?.error?.message ?? 'That could not be saved.');
          return false;
        }
        if (payload?.data) applyServerCart(payload.data as ServerCart);
        return true;
      } catch {
        /*
         * A network failure is ambiguous: the request may have been applied
         * before the response was lost. Retrying is only safe because the
         * body carries the SAME operationKey, so the server absorbs the
         * duplicate instead of adding twice.
         */
        if (retries > 0) {
          await new Promise((r) => setTimeout(r, 400));
          return request(path, init, retries - 1);
        }
        setError('Network error — your bag may not have been changed. Refresh to check.');
        return false;
      } finally {
        setLoading(false);
      }
    },
    [applyServerCart]
  );

  useEffect(() => {
    void request('/api/v1/cart');
  }, [request]);

  const add = useCallback<CartCtx['add']>(
    async (p, opts = {}) => {
      // A server cart holds VARIANTS. Without one there is nothing to add,
      // and guessing a size on the customer's behalf is exactly what the
      // catalogue work went to lengths to prevent.
      const variantId = opts.variant?.id;
      if (!variantId) {
        setError('Choose the options you want first.');
        return false;
      }

      /*
       * ONE key per logical add action.
       *
       * Minted here, at the moment the customer acts, and carried through
       * every retry of THAT action. A second tap is a new action and gets a
       * new key, so it genuinely increments — which is what the customer
       * asked for. A retry of the first tap reuses its key and is absorbed.
       */
      const operationKey = newOperationKey();

      const ok = await request('/api/v1/cart/items', {
        method: 'POST',
        body: JSON.stringify({ variantId, quantity: opts.qty ?? 1, operationKey }),
      });

      if (ok && !opts.silent) setDrawerOpen(true);
      return ok;
    },
    [request]
  );

  const applyCoupon = useCallback(
    (code: string) => {
      const normalized = code.trim().toUpperCase();
      const found = coupons.find((c) => c.code === normalized);
      if (!found) {
        setCouponError('That code is not valid.');
        return false;
      }
      if (subtotal < found.minSpend) {
        setCouponError(`${found.code} needs a subtotal of at least $${found.minSpend}.`);
        return false;
      }
      setCouponError(null);
      setCoupon(normalized);
      return true;
    },
    [subtotal, setCoupon]
  );

  const totals = useCallback<CartCtx['totals']>(
    (shippingPrice) => {
      const found = coupons.find((c) => c.code === coupon);
      let discount = 0;
      let shipping = shippingPrice;

      if (found && subtotal >= found.minSpend) {
        if (found.type === 'percent') discount = (subtotal * found.value) / 100;
        else if (found.type === 'flat') discount = Math.min(found.value, subtotal);
        else if (found.type === 'shipping') shipping = 0;
      }

      const taxable = Math.max(0, subtotal - discount);
      const tax = taxable * TAX_RATE;
      return {
        subtotal: round(subtotal),
        discount: round(discount),
        shipping: round(shipping),
        tax: round(tax),
        total: round(taxable + shipping + tax),
      };
    },
    [coupon, subtotal]
  );

  const value = useMemo<CartCtx>(
    () => ({
      lines,
      count: lines.reduce((n, l) => n + l.qty, 0),
      subtotal,
      currency,
      loading,
      error,
      hasIssues: lines.some((l) => l.unavailable),
      coupon,
      couponError,
      drawerOpen,
      setDrawerOpen,
      add,
      refresh: () => request('/api/v1/cart'),
      remove: (key) =>
        request('/api/v1/cart/items', {
          method: 'DELETE',
          body: JSON.stringify({ variantId: key }),
        }),
      setQty: (key, qty) =>
        qty <= 0
          ? request('/api/v1/cart/items', {
              method: 'DELETE',
              body: JSON.stringify({ variantId: key }),
            })
          : request('/api/v1/cart/items', {
              method: 'PATCH',
              body: JSON.stringify({ variantId: key, quantity: qty }),
            }),
      clear: () => request('/api/v1/cart/clear', { method: 'POST' }),
      applyCoupon,
      clearCoupon: () => {
        setCoupon(null);
        setCouponError(null);
      },
      totals,
    }),
    [
      lines, subtotal, currency, loading, error, coupon, couponError,
      drawerOpen, add, applyCoupon, totals, request, setCoupon,
    ]
  );

  return <CartContext.Provider value={value}>{children}</CartContext.Provider>;
}

export function useCart() {
  const ctx = useContext(CartContext);
  if (!ctx) throw new Error('useCart must be used within <StoreProvider>');
  return ctx;
}

/* ------------------------------------------------------------------ */
/*  Orders                                                             */
/* ------------------------------------------------------------------ */

type OrdersCtx = {
  orders: Order[];
  byId: (id: string) => Order | undefined;
  place: (order: Order) => void;
  advance: (id: string, status: OrderStatus, note?: string) => Order | undefined;
};

const OrdersContext = createContext<OrdersCtx | null>(null);

function OrdersProvider({ children }: { children: ReactNode }) {
  const [orders, setOrders] = usePersisted<Order[]>('orders', []);

  const value = useMemo<OrdersCtx>(
    () => ({
      orders,
      byId: (id) => orders.find((o) => o.id === id),
      place: (order) => setOrders((prev) => [order, ...prev]),
      advance: (id, status, note) => {
        let updated: Order | undefined;
        setOrders((prev) =>
          prev.map((o) => {
            if (o.id !== id) return o;
            updated = {
              ...o,
              status,
              timeline: [
                ...o.timeline,
                { status, at: new Date().toISOString(), note: note ?? statusNote(status) },
              ],
            };
            return updated;
          })
        );
        return updated;
      },
    }),
    [orders, setOrders]
  );

  return <OrdersContext.Provider value={value}>{children}</OrdersContext.Provider>;
}

export function useOrders() {
  const ctx = useContext(OrdersContext);
  if (!ctx) throw new Error('useOrders must be used within <StoreProvider>');
  return ctx;
}

/* ------------------------------------------------------------------ */
/*  Outbox (sent email)                                                */
/* ------------------------------------------------------------------ */

type MailCtx = {
  outbox: MailMessage[];
  record: (m: MailMessage) => void;
  clear: () => void;
};

const MailContext = createContext<MailCtx | null>(null);

function MailProvider({ children }: { children: ReactNode }) {
  const [outbox, setOutbox] = usePersisted<MailMessage[]>('outbox', []);
  const value = useMemo<MailCtx>(
    () => ({
      outbox,
      record: (m) => setOutbox((prev) => [m, ...prev].slice(0, 40)),
      clear: () => setOutbox([]),
    }),
    [outbox, setOutbox]
  );
  return <MailContext.Provider value={value}>{children}</MailContext.Provider>;
}

export function useMail() {
  const ctx = useContext(MailContext);
  if (!ctx) throw new Error('useMail must be used within <StoreProvider>');
  return ctx;
}

/* ------------------------------------------------------------------ */
/*  Wishlist + admin session + toasts                                  */
/* ------------------------------------------------------------------ */

type MiscCtx = {
  /** Saved PRODUCT ids, from the server. */
  wishlist: string[];
  toggleWish: (productId: string) => void;
  isWished: (productId: string) => boolean;
  wishlistLoading: boolean;
  admin: boolean;
  signIn: () => void;
  signOut: () => void;
  toasts: { id: number; text: string }[];
  toast: (text: string) => void;
};

const MiscContext = createContext<MiscCtx | null>(null);

function MiscProvider({ children }: { children: ReactNode }) {
  /**
   * Saved items live on the server, so they follow a customer between
   * devices and survive clearing site data. The list here is a cache of
   * product ids used to render heart state; every change round-trips.
   */
  const [wishlist, setWishlist] = useState<string[]>([]);
  const [wishlistLoading, setWishlistLoading] = useState(true);
  const [admin, setAdmin] = usePersisted<boolean>('admin', false);
  const [toasts, setToasts] = useState<{ id: number; text: string }[]>([]);

  const toast = useCallback((text: string) => {
    const id = Date.now() + Math.floor(performance.now() % 1000);
    setToasts((prev) => [...prev, { id, text }]);
    window.setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), 3200);
  }, []);

  const loadWishlist = useCallback(async () => {
    try {
      const res = await fetch('/api/v1/wishlist');
      if (!res.ok) return;
      const payload = await res.json();
      setWishlist(
        ((payload?.data?.items ?? []) as { productId: string }[]).map((i) => i.productId)
      );
    } catch {
      /* offline: the heart state simply stays as it is */
    } finally {
      setWishlistLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadWishlist();
  }, [loadWishlist]);

  const toggleWish = useCallback(
    async (productId: string) => {
      const saved = wishlist.includes(productId);
      // Optimistic, then reconciled against the server's answer — a heart
      // that lags a round trip feels broken.
      setWishlist((prev) =>
        saved ? prev.filter((w) => w !== productId) : [...prev, productId]
      );

      try {
        const res = await fetch('/api/v1/wishlist/items', {
          method: saved ? 'DELETE' : 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ productId }),
        });
        const payload = await res.json().catch(() => null);
        if (payload?.data?.items) {
          setWishlist((payload.data.items as { productId: string }[]).map((i) => i.productId));
        } else if (!res.ok) {
          void loadWishlist();
        }
      } catch {
        void loadWishlist();
      }
    },
    [wishlist, loadWishlist]
  );

  const value = useMemo<MiscCtx>(
    () => ({
      wishlist,
      wishlistLoading,
      toggleWish,
      isWished: (id) => wishlist.includes(id),
      admin,
      signIn: () => setAdmin(true),
      signOut: () => setAdmin(false),
      toasts,
      toast,
    }),
    [wishlist, wishlistLoading, toggleWish, admin, toasts, toast, setAdmin]
  );

  return <MiscContext.Provider value={value}>{children}</MiscContext.Provider>;
}

export function useMisc() {
  const ctx = useContext(MiscContext);
  if (!ctx) throw new Error('useMisc must be used within <StoreProvider>');
  return ctx;
}

/* ------------------------------------------------------------------ */

export function StoreProvider({ children }: { children: ReactNode }) {
  return (
    <CatalogProvider>
      <CartProvider>
        <OrdersProvider>
          <MailProvider>
            <MiscProvider>{children}</MiscProvider>
          </MailProvider>
        </OrdersProvider>
      </CartProvider>
    </CatalogProvider>
  );
}

const round = (n: number) => Math.round(n * 100) / 100;

export function statusNote(status: OrderStatus) {
  switch (status) {
    case 'placed':
      return 'Order received and payment authorised.';
    case 'confirmed':
      return 'Payment captured. Your order is being prepared.';
    case 'packed':
      return 'Packed at our Antwerp warehouse.';
    case 'shipped':
      return 'Handed to the carrier and on its way.';
    case 'delivered':
      return 'Delivered. We hope it fits beautifully.';
    case 'cancelled':
      return 'Order cancelled and payment released.';
  }
}
