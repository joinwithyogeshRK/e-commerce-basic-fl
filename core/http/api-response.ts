import { NextResponse } from 'next/server';
import { toAppError } from '../errors/app-error';
import { getContext } from '../observability/context';

/**
 * One response envelope for every /api/v1 endpoint.
 *
 * Clients should never have to guess the shape of a response. `ok` is the
 * discriminant; `meta.requestId` is echoed on every response, success or
 * failure, so a customer can quote it to support and we can find the exact
 * request in the logs.
 */

export type ApiMeta = {
  requestId: string;
  timestamp: string;
  [key: string]: unknown;
};

export type ApiSuccess<T> = { ok: true; data: T; meta: ApiMeta };

export type ApiFailure = {
  ok: false;
  error: {
    code: string;
    message: string;
    details?: unknown;
    /** Whether a client may safely retry this exact request. */
    retryable: boolean;
  };
  meta: ApiMeta;
};

export type ApiEnvelope<T> = ApiSuccess<T> | ApiFailure;

export type Pagination = {
  limit: number;
  /** Opaque keyset cursor. Offsets are not used — see docs/ARCHITECTURE.md. */
  nextCursor: string | null;
  hasMore: boolean;
};

function meta(extra?: Record<string, unknown>): ApiMeta {
  return {
    requestId: getContext()?.requestId ?? 'unknown',
    timestamp: new Date().toISOString(),
    ...extra,
  };
}

export function success<T>(
  data: T,
  init: { status?: number; headers?: HeadersInit; meta?: Record<string, unknown> } = {}
): NextResponse<ApiSuccess<T>> {
  return NextResponse.json(
    { ok: true as const, data, meta: meta(init.meta) },
    { status: init.status ?? 200, headers: init.headers }
  );
}

export function failure(e: unknown, headers?: HeadersInit): NextResponse<ApiFailure> {
  const appError = toAppError(e);
  return NextResponse.json(
    {
      ok: false as const,
      error: {
        code: appError.code,
        // publicMessage is generic for INTERNAL, so stack traces and SQL
        // never leak to a client.
        message: appError.publicMessage,
        details: appError.code === 'INTERNAL' ? undefined : appError.details,
        retryable: appError.retryable,
      },
      meta: meta(),
    },
    { status: appError.status, headers }
  );
}

export function paginated<T>(
  items: T[],
  pagination: Pagination,
  init?: { headers?: HeadersInit }
): NextResponse<ApiSuccess<{ items: T[]; pagination: Pagination }>> {
  return success({ items, pagination }, { headers: init?.headers });
}
