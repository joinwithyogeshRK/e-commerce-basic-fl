export type Category = 'clothing' | 'footwear' | 'accessories';
export type Gender = 'men' | 'women' | 'unisex';

export type ColorOption = { name: string; hex: string; image: string };

export type Product = {
  id: string;
  slug: string;
  name: string;
  brand: string;
  category: Category;
  subcategory: string;
  gender: Gender;
  price: number;
  compareAt?: number;
  description: string;
  details: string[];
  material: string;
  care: string;
  colors: ColorOption[];
  sizes: string[];
  stock: number;
  rating: number;
  reviewCount: number;
  tags: string[];
  badge?: string;
  featured?: boolean;
  createdAt: string;
  /**
   * ISO currency of `price`/`compareAt`.
   *
   * Optional because the legacy localStorage demo catalogue predates it and
   * is USD. Catalogue-backed products always carry it, so a price rendered
   * from the database is never labelled with a currency it is not in.
   */
  currency?: string;
};

export type CartLine = {
  key: string;
  productId: string;
  name: string;
  slug: string;
  image: string;
  price: number;
  /**
   * Legacy display fields, kept so existing cart/checkout markup renders
   * unchanged. `optionLabel` supersedes them for products whose dimensions
   * are neither size nor colour (a watch strap, a necklace length).
   */
  color: string;
  size: string;
  qty: number;
  /** The resolved purchasable variant. Present for catalogue-backed lines. */
  variantId?: string;
  sku?: string;
  /** Exact option tuple chosen, e.g. `{ strap: 'Leather' }`. */
  options?: Record<string, string>;
  /** Rendered summary of `options`, e.g. `Sand · XL`. */
  optionLabel?: string;

  /* ---- server-evaluated state, refreshed on every cart read ---- */

  /** True when this line cannot currently be purchased. */
  unavailable?: boolean;
  /** Plain-language reason, e.g. "Only 2 available." */
  issue?: string | null;
  /** Sellable units right now; null when the variant is untracked. */
  available?: number | null;
  /** True when the live price differs from the price when it was added. */
  priceChanged?: boolean;
  /** The price at the time it was added, for the changed-since indicator. */
  previousPrice?: number;
  /** ISO currency of `price`. */
  currency?: string;
  /** Reference "was" price, when the variant carries a valid one. */
  compareAt?: number;
};

export type Address = {
  fullName: string;
  email: string;
  phone: string;
  line1: string;
  line2?: string;
  city: string;
  state: string;
  postalCode: string;
  country: string;
};

export type PaymentMethod = 'card' | 'upi' | 'cod';

export type OrderStatus =
  | 'placed'
  | 'confirmed'
  | 'packed'
  | 'shipped'
  | 'delivered'
  | 'cancelled';

export type TimelineEntry = { status: OrderStatus; at: string; note: string };

export type Order = {
  id: string;
  items: CartLine[];
  address: Address;
  shippingMethod: { id: string; label: string; price: number; eta: string };
  payment: {
    method: PaymentMethod;
    status: 'paid' | 'pending' | 'failed';
    reference: string;
    last4?: string;
    brand?: string;
  };
  totals: {
    subtotal: number;
    shipping: number;
    tax: number;
    discount: number;
    total: number;
  };
  coupon?: string;
  status: OrderStatus;
  timeline: TimelineEntry[];
  createdAt: string;
  estimatedDelivery: string;
};

export type MailMessage = {
  id: string;
  to: string;
  subject: string;
  preheader: string;
  html: string;
  kind: 'order_confirmation' | 'payment_receipt' | 'shipping_update' | 'welcome' | 'admin_alert';
  sentAt: string;
  provider: 'simulated' | 'resend';
};

export type ChatMessage = {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  at: string;
  products?: string[];
  suggestions?: string[];
  action?: { type: 'add_to_cart'; productId: string; size?: string } | { type: 'navigate'; href: string };
};
