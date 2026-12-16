import { AppError } from '@/core/errors/app-error';
import { log } from '@/core/observability/context';

/**
 * Shiprocket, as this application uses it.
 *
 * Shiprocket is a courier aggregator: it quotes rates across carriers, books
 * the parcel, returns an airway bill and pushes scan updates back. This file
 * is the whole of our contact with it — configuration, the token, and one
 * wrapper per endpoint we actually call.
 *
 * ── Authentication is a password, not a key ───────────────────────────────
 * Shiprocket has no API-key scheme. You POST an email and password to
 * `/auth/login` and get a bearer token good for ten days. That has two
 * consequences this file is built around:
 *
 *   1. The credentials are the account. They are read from the environment,
 *      never logged, never returned to a caller, and never sent anywhere but
 *      Shiprocket's login endpoint.
 *   2. Logging in on every request would be both slow and rude, so the token
 *      is cached in the module and refreshed before it expires. A serverless
 *      instance that is recycled simply logs in again.
 *
 * Create a dedicated API user in the Shiprocket dashboard rather than using
 * the owner login: it can be revoked without locking anyone out.
 */

const API = 'https://apiv2.shiprocket.in/v1/external';

/** Shiprocket says ten days. Refreshed at nine to leave room for clock skew. */
const TOKEN_TTL_MS = 9 * 24 * 60 * 60 * 1000;

export type ShiprocketConfig = {
  email: string;
  password: string;
  /**
   * The pickup location *nickname* configured in the Shiprocket dashboard,
   * not an address. Shiprocket rejects an order whose `pickup_location` does
   * not match one it already knows.
   */
  pickupLocation: string;
  /** The postcode parcels leave from, for rate quotes. */
  pickupPostcode: string;
  /** Shared secret echoed by Shiprocket's webhook as `x-api-key`. */
  webhookToken: string;
};

export function readShiprocketConfig(
  env: NodeJS.ProcessEnv = process.env
): { configured: true; config: ShiprocketConfig } | { configured: false; missing: string[] } {
  const email = env.SHIPROCKET_EMAIL?.trim();
  const password = env.SHIPROCKET_PASSWORD?.trim();
  const pickupLocation = env.SHIPROCKET_PICKUP_LOCATION?.trim();
  const pickupPostcode = env.SHIPROCKET_PICKUP_POSTCODE?.trim();
  const webhookToken = env.SHIPROCKET_WEBHOOK_TOKEN?.trim();

  const missing: string[] = [];
  if (!email) missing.push('SHIPROCKET_EMAIL');
  if (!password) missing.push('SHIPROCKET_PASSWORD');
  if (!pickupLocation) missing.push('SHIPROCKET_PICKUP_LOCATION');
  if (!pickupPostcode) missing.push('SHIPROCKET_PICKUP_POSTCODE');
  if (!webhookToken) missing.push('SHIPROCKET_WEBHOOK_TOKEN');

  if (missing.length > 0) return { configured: false, missing };
  return {
    configured: true,
    config: {
      email: email!,
      password: password!,
      pickupLocation: pickupLocation!,
      pickupPostcode: pickupPostcode!,
      webhookToken: webhookToken!,
    },
  };
}

export function isShiprocketConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return readShiprocketConfig(env).configured;
}

export function requireShiprocketConfig(env: NodeJS.ProcessEnv = process.env): ShiprocketConfig {
  const result = readShiprocketConfig(env);
  if (!result.configured) {
    throw new AppError('DEPENDENCY_UNAVAILABLE', 'Delivery is not available yet.', {
      details: { missing: result.missing },
    });
  }
  return result.config;
}

/* ------------------------------------------------------------------ *
 *  Token
 * ------------------------------------------------------------------ */

type CachedToken = { token: string; expiresAt: number; forEmail: string };
let cached: CachedToken | null = null;

/** Exposed for tests, which must not inherit a token from another test. */
export function resetShiprocketToken(): void {
  cached = null;
}

async function login(config: ShiprocketConfig): Promise<string> {
  let response: Response;
  try {
    response = await fetch(`${API}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: config.email, password: config.password }),
    });
  } catch (error) {
    log().error('shipping.shiprocket_unreachable', { error: String(error) });
    throw new AppError('DEPENDENCY_UNAVAILABLE', 'Could not reach the delivery provider.');
  }

  const body = (await response.json().catch(() => null)) as { token?: string; message?: string } | null;

  if (!response.ok || !body?.token) {
    // Shiprocket's message names the account on a bad password. Logged, never
    // returned — a sign-in failure must not become a caller-visible hint.
    log().error('shipping.shiprocket_login_failed', {
      status: response.status,
      reason: body?.message ?? 'unknown',
    });
    throw new AppError('DEPENDENCY_UNAVAILABLE', 'Delivery provider sign-in failed.');
  }

  cached = {
    token: body.token,
    expiresAt: Date.now() + TOKEN_TTL_MS,
    forEmail: config.email,
  };
  log().info('shipping.shiprocket_authenticated');
  return body.token;
}

async function token(config: ShiprocketConfig): Promise<string> {
  // `forEmail` matters: swapping credentials must not keep using a token
  // minted for the old account, which would silently ship from the wrong one.
  if (cached && cached.expiresAt > Date.now() && cached.forEmail === config.email) {
    return cached.token;
  }
  return login(config);
}

/* ------------------------------------------------------------------ *
 *  Request
 * ------------------------------------------------------------------ */

type RequestOptions = {
  method?: 'GET' | 'POST';
  query?: Record<string, string | number | undefined>;
  body?: unknown;
  /** Set once a 401 has already been retried, so a loop cannot form. */
  retried?: boolean;
};

async function call<T>(
  path: string,
  config: ShiprocketConfig,
  options: RequestOptions = {}
): Promise<T> {
  const url = new URL(`${API}${path}`);
  for (const [key, value] of Object.entries(options.query ?? {})) {
    if (value !== undefined) url.searchParams.set(key, String(value));
  }

  const bearer = await token(config);

  let response: Response;
  try {
    response = await fetch(url, {
      method: options.method ?? 'GET',
      headers: {
        authorization: `Bearer ${bearer}`,
        'content-type': 'application/json',
      },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
  } catch (error) {
    log().error('shipping.shiprocket_unreachable', { path, error: String(error) });
    throw new AppError('DEPENDENCY_UNAVAILABLE', 'Could not reach the delivery provider.');
  }

  // A token can be revoked in the dashboard long before it expires on paper.
  // One silent re-login, then the failure is real.
  if (response.status === 401 && !options.retried) {
    log().warn('shipping.shiprocket_token_rejected', { path });
    cached = null;
    return call<T>(path, config, { ...options, retried: true });
  }

  const body = (await response.json().catch(() => null)) as T & { message?: string };

  if (!response.ok) {
    log().error('shipping.shiprocket_request_failed', {
      path,
      status: response.status,
      reason: body?.message ?? 'unknown',
    });
    throw new AppError(
      response.status >= 500 ? 'DEPENDENCY_UNAVAILABLE' : 'VALIDATION_FAILED',
      'The delivery provider refused that request.'
    );
  }

  return body;
}

/* ------------------------------------------------------------------ *
 *  Endpoints
 * ------------------------------------------------------------------ */

export type CourierQuote = {
  courierCompanyId: number;
  courierName: string;
  /** Rupees, as Shiprocket quotes them. Converted to minor units by the caller. */
  rate: number;
  /** Shiprocket's estimate, free text — "3-4 days", a date, or absent. */
  estimatedDays: string | null;
  codAvailable: boolean;
};

type ServiceabilityResponse = {
  data?: {
    available_courier_companies?: {
      courier_company_id?: number;
      courier_name?: string;
      rate?: number;
      etd?: string;
      estimated_delivery_days?: string;
      cod?: number;
    }[];
  };
};

/**
 * What it costs to send this parcel to this postcode, per courier.
 *
 * Returns every serviceable option rather than picking one, because choosing
 * is a business decision — cheapest, fastest and most reliable are three
 * different couriers and this file has no opinion about which matters.
 *
 * An empty list is a real answer: nobody delivers there.
 */
export async function getCourierQuotes(
  params: { deliveryPostcode: string; weightKg: number; cod: boolean },
  config: ShiprocketConfig
): Promise<CourierQuote[]> {
  const body = await call<ServiceabilityResponse>('/courier/serviceability/', config, {
    query: {
      pickup_postcode: config.pickupPostcode,
      delivery_postcode: params.deliveryPostcode,
      // Shiprocket rejects a zero weight. A parcel always weighs something.
      weight: Math.max(params.weightKg, 0.05).toFixed(2),
      cod: params.cod ? 1 : 0,
    },
  });

  return (body.data?.available_courier_companies ?? [])
    .filter((c) => typeof c.rate === 'number' && typeof c.courier_company_id === 'number')
    .map((c) => ({
      courierCompanyId: c.courier_company_id!,
      courierName: c.courier_name ?? 'Courier',
      rate: c.rate!,
      estimatedDays: c.etd ?? c.estimated_delivery_days ?? null,
      codAvailable: c.cod === 1,
    }));
}

export type ShiprocketOrderItem = {
  name: string;
  sku: string;
  units: number;
  /** Rupees per unit. */
  sellingPrice: number;
};

export type CreatedShipment = {
  providerOrderId: string;
  providerShipmentId: string;
};

/**
 * Registers one of our orders with Shiprocket.
 *
 * `order_id` is our own order number, so a human reconciling the two systems
 * has something to join on — and so a repeat call is rejected by Shiprocket
 * as a duplicate rather than silently booking a second parcel.
 */
export async function createShiprocketOrder(
  input: {
    orderNumber: string;
    orderDate: string;
    customerName: string;
    customerLastName: string;
    address: string;
    addressLine2?: string;
    city: string;
    state: string;
    pincode: string;
    country: string;
    email: string;
    phone: string;
    items: ShiprocketOrderItem[];
    /** Rupees. */
    subTotal: number;
    paymentMethod: 'Prepaid' | 'COD';
    weightKg: number;
    lengthCm: number;
    breadthCm: number;
    heightCm: number;
  },
  config: ShiprocketConfig
): Promise<CreatedShipment> {
  const body = await call<{ order_id?: number | string; shipment_id?: number | string; message?: string }>(
    '/orders/create/adhoc',
    config,
    {
      method: 'POST',
      body: {
        order_id: input.orderNumber,
        order_date: input.orderDate,
        pickup_location: config.pickupLocation,
        billing_customer_name: input.customerName,
        billing_last_name: input.customerLastName,
        billing_address: input.address,
        billing_address_2: input.addressLine2 ?? '',
        billing_city: input.city,
        billing_pincode: input.pincode,
        billing_state: input.state,
        billing_country: input.country,
        billing_email: input.email,
        billing_phone: input.phone,
        shipping_is_billing: true,
        order_items: input.items.map((i) => ({
          name: i.name,
          sku: i.sku,
          units: i.units,
          selling_price: i.sellingPrice,
        })),
        payment_method: input.paymentMethod,
        sub_total: input.subTotal,
        length: input.lengthCm,
        breadth: input.breadthCm,
        height: input.heightCm,
        weight: input.weightKg,
      },
    }
  );

  if (!body.order_id || !body.shipment_id) {
    log().error('shipping.shiprocket_order_incomplete', { reason: body.message ?? 'no ids returned' });
    throw new AppError('DEPENDENCY_UNAVAILABLE', 'The delivery provider did not return a shipment.');
  }

  return {
    providerOrderId: String(body.order_id),
    providerShipmentId: String(body.shipment_id),
  };
}

export type AssignedAwb = {
  awbCode: string;
  courierName: string;
  courierCompanyId: number | null;
};

/**
 * Books a courier and gets the airway bill.
 *
 * Omitting `courier_id` lets Shiprocket pick by the account's own rules,
 * which is the right default — the alternative is this codebase holding an
 * opinion about carriers that nobody in the business has expressed.
 */
export async function assignAwb(
  params: { providerShipmentId: string; courierCompanyId?: number },
  config: ShiprocketConfig
): Promise<AssignedAwb> {
  const body = await call<{
    response?: { data?: { awb_code?: string; courier_name?: string; courier_company_id?: number } };
    message?: string;
  }>('/courier/assign/awb', config, {
    method: 'POST',
    body: {
      shipment_id: Number(params.providerShipmentId),
      ...(params.courierCompanyId ? { courier_id: params.courierCompanyId } : {}),
    },
  });

  const data = body.response?.data;
  if (!data?.awb_code) {
    log().error('shipping.shiprocket_awb_failed', { reason: body.message ?? 'no awb returned' });
    throw new AppError('DEPENDENCY_UNAVAILABLE', 'The courier did not return a tracking number.');
  }

  return {
    awbCode: data.awb_code,
    courierName: data.courier_name ?? 'Courier',
    courierCompanyId: data.courier_company_id ?? null,
  };
}

/** Asks the courier to collect. Returns the scheduled date, when one is given. */
export async function schedulePickup(
  params: { providerShipmentId: string },
  config: ShiprocketConfig
): Promise<{ scheduledFor: string | null }> {
  const body = await call<{ pickup_scheduled_date?: string; response?: { pickup_scheduled_date?: string } }>(
    '/courier/generate/pickup',
    config,
    { method: 'POST', body: { shipment_id: [Number(params.providerShipmentId)] } }
  );

  return {
    scheduledFor: body.pickup_scheduled_date ?? body.response?.pickup_scheduled_date ?? null,
  };
}

export type TrackingScan = {
  status: string;
  description: string | null;
  location: string | null;
  occurredAt: string;
};

type TrackingResponse = {
  tracking_data?: {
    track_status?: number;
    shipment_status?: number | string;
    shipment_track?: { current_status?: string; delivered_date?: string }[];
    shipment_track_activities?: {
      date?: string;
      status?: string;
      activity?: string;
      location?: string;
    }[];
  };
};

/** The courier's scan history for one airway bill, oldest first. */
export async function trackByAwb(
  awbCode: string,
  config: ShiprocketConfig
): Promise<{ currentStatus: string | null; scans: TrackingScan[] }> {
  const body = await call<TrackingResponse>(
    `/courier/track/awb/${encodeURIComponent(awbCode)}`,
    config
  );

  const data = body.tracking_data;
  const scans = (data?.shipment_track_activities ?? [])
    .filter((a) => a.date && (a.status || a.activity))
    .map((a) => ({
      status: (a.status ?? a.activity ?? 'Update').trim(),
      description: a.activity?.trim() ?? null,
      location: a.location?.trim() ?? null,
      occurredAt: a.date!,
    }))
    // Shiprocket returns newest first; stored oldest first so a customer reads
    // the journey in the order it happened.
    .reverse();

  return {
    currentStatus: data?.shipment_track?.[0]?.current_status ?? null,
    scans,
  };
}
