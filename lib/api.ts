/**
 * Browser-side client for `/api/v1`.
 *
 * Every response from that API is an envelope — `{ ok, data }` or
 * `{ ok: false, error }` — so unwrapping it in one place means no component
 * has to remember the shape, and a server error surfaces as a thrown
 * `ApiError` carrying the message the API chose to show a customer.
 */

export class ApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly details: unknown;

  constructor(message: string, code: string, status: number, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

type Envelope<T> =
  | { ok: true; data: T }
  | { ok: false; error: { code: string; message: string; details?: unknown } };

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  // FormData sets its own content-type, including the multipart boundary the
  // server needs to split the parts. Declaring JSON over the top of it makes
  // the body unparseable at the other end.
  const sendsForm = typeof FormData !== 'undefined' && init?.body instanceof FormData;
  try {
    res = await fetch(`/api/v1${path}`, {
      ...init,
      headers: {
        ...(init?.body && !sendsForm ? { 'content-type': 'application/json' } : {}),
        ...init?.headers,
      },
      // Session and guest-cart cookies are httpOnly; they ride along here.
      credentials: 'same-origin',
    });
  } catch {
    throw new ApiError('Could not reach the store. Check your connection.', 'NETWORK', 0);
  }

  let payload: Envelope<T> | null = null;
  try {
    payload = (await res.json()) as Envelope<T>;
  } catch {
    // A non-JSON body means something upstream failed before the handler ran.
    throw new ApiError('Something went wrong. Please try again.', 'BAD_RESPONSE', res.status);
  }

  if (!payload || payload.ok !== true) {
    const err = payload && 'error' in payload ? payload.error : null;
    throw new ApiError(
      err?.message ?? 'Something went wrong. Please try again.',
      err?.code ?? 'UNKNOWN',
      res.status,
      err?.details
    );
  }

  return payload.data;
}

export const api = {
  get: <T>(path: string) => request<T>(path),
  post: <T>(path: string, body?: unknown) =>
    request<T>(path, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body) }),
  patch: <T>(path: string, body?: unknown) =>
    request<T>(path, { method: 'PATCH', body: body === undefined ? undefined : JSON.stringify(body) }),
  put: <T>(path: string, body?: unknown) =>
    request<T>(path, { method: 'PUT', body: body === undefined ? undefined : JSON.stringify(body) }),
  del: <T>(path: string, body?: unknown) =>
    request<T>(path, { method: 'DELETE', body: body === undefined ? undefined : JSON.stringify(body) }),
  /** Multipart POST — file uploads. Same envelope handling as the rest. */
  upload: <T>(path: string, form: FormData) =>
    request<T>(path, { method: 'POST', body: form }),
};

/**
 * A key for the cart's transactional idempotency. A double-tapped "add to
 * bag" on a slow connection should add one unit, not two, so each distinct
 * user intent gets one key and a retry reuses it.
 */
export function operationKey(prefix: string): string {
  const rand =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return `${prefix}-${rand}`.slice(0, 64);
}
