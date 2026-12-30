import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { failure, success } from './api-response';
import { AppError, toAppError } from '../errors/app-error';
import { runWithContext, log } from '../observability/context';
import { correlationId } from '../ids';
import { resolveSession, SESSION_COOKIE, type SessionPrincipal } from '../security/session';
import { getClerkPrincipal } from '../security/clerk-session';
import { requirePermission, type Permission } from '../security/rbac';
import { enforceRateLimit, POLICIES, type RateLimitPolicy } from '../security/rate-limit';
import { withIdempotency, type JsonSafe } from './idempotency';

/**
 * The single HTTP boundary.
 *
 * Every /api/v1 route handler is wrapped by `route()`, which is the one place
 * that: establishes request context, authenticates, authorises, rate limits,
 * validates input, applies idempotency and converts errors into the response
 * envelope. Handlers below this line receive validated input and a resolved
 * principal, and may simply throw AppError.
 *
 * Centralising it means a new endpoint cannot *forget* a security control —
 * the control is in the wrapper, not in a checklist.
 */

export type RouteContext<TBody, TQuery, TParams> = {
  req: NextRequest;
  body: TBody;
  query: TQuery;
  params: TParams;
  principal: SessionPrincipal | null;
  requestId: string;
  /**
   * Response headers the handler wants set — `Set-Cookie`, principally.
   *
   * Handlers cannot reach the Response object, and `cookies()` from
   * `next/headers` throws outside a request scope, which makes any handler
   * that calls it impossible to invoke from a test. Collecting headers here
   * keeps cookie-setting in the one place that builds the response, and
   * keeps handlers callable directly.
   */
  setHeader: (name: string, value: string) => void;
};

type Schemas<TBody, TQuery, TParams> = {
  body?: z.ZodType<TBody>;
  query?: z.ZodType<TQuery>;
  params?: z.ZodType<TParams>;
};

export type RouteOptions<TBody, TQuery, TParams> = {
  /** `required` rejects anonymous callers; `optional` resolves if present. */
  auth?: 'none' | 'optional' | 'required';
  permission?: Permission;
  rateLimit?: RateLimitPolicy;
  /** Requires an Idempotency-Key header and dedupes on it. */
  idempotency?: { scope: string };
  schemas?: Schemas<TBody, TQuery, TParams>;
  /** Success status; defaults to 200. */
  status?: number;
};

function clientIdentifier(req: NextRequest, principal: SessionPrincipal | null): string {
  if (principal) return `user:${principal.userId}`;
  const fwd = req.headers.get('x-forwarded-for');
  const ip = fwd?.split(',')[0]?.trim() || req.headers.get('x-real-ip') || 'unknown';
  return `ip:${ip}`;
}

export function route<TBody = undefined, TQuery = undefined, TParams = undefined, TResult = unknown>(
  options: RouteOptions<TBody, TQuery, TParams>,
  handler: (ctx: RouteContext<TBody, TQuery, TParams>) => Promise<TResult>
) {
  // Next 15 type-checks the exported handler signature against its generated
  // RouteContext, which declares `params` as required (an already-resolved
  // empty object for static routes). An optional second argument fails that
  // check, so it is declared required and read defensively.
  return async (
    req: NextRequest,
    segment: { params: Promise<Record<string, string>> }
  ): Promise<Response> => {
    const incomingId = req.headers.get('x-request-id');
    const requestId = incomingId && /^[\w-]{8,64}$/.test(incomingId) ? incomingId : correlationId();

    return runWithContext({ requestId, correlationId: requestId }, async () => {
      const started = Date.now();
      let rlHeaders: Record<string, string> = {};

      try {
        /* ---------- authentication ---------- */
        let principal: SessionPrincipal | null = null;
        if (options.auth && options.auth !== 'none') {
          // Read from the request rather than `cookies()` from next/headers.
          // Both see the same cookie, but `cookies()` requires Next's dynamic
          // request scope, which makes a route handler impossible to invoke
          // from a test — and an authorisation path that cannot be tested is
          // the last place to accept that trade.
          /**
           * Clerk first, then the cookie — the SAME order the page guard
           * uses, and that identical order is the whole point.
           *
           * ── What happens when the two disagree ─────────────────────────
           * They did. This path tried the cookie first and the page guard
           * tried Clerk first, so one person holding both resolved as two
           * different users depending on which code ran: the checkout API
           * placed an order under their phone-OTP account, and the order
           * page then looked for it under their Clerk account and returned
           * 404. An order that exists and cannot be seen by the person who
           * paid for it.
           *
           * `getClerkPrincipal` is safe to call here: it catches everything,
           * including `auth()` throwing outside Next's request scope, so a
           * route invoked from a test simply falls through to the cookie.
           */
          principal = await getClerkPrincipal();
          if (!principal) {
            principal = await resolveSession(req.cookies.get(SESSION_COOKIE)?.value);
          }

          if (options.auth === 'required' && !principal) throw AppError.unauthenticated();
        }

        /* ---------- authorisation ---------- */
        if (options.permission) requirePermission(principal, options.permission);

        /* ---------- rate limiting ---------- */
        if (options.rateLimit) {
          rlHeaders = await enforceRateLimit(
            clientIdentifier(req, principal),
            options.rateLimit
          );
        }

        /* ---------- validation ---------- */
        const rawParams = segment?.params ? await segment.params : {};
        const url = new URL(req.url);
        const rawQuery = Object.fromEntries(url.searchParams.entries());

        let rawBody: unknown = undefined;
        if (options.schemas?.body) {
          try {
            rawBody = await req.json();
          } catch {
            throw AppError.validation('Request body must be valid JSON');
          }
        }

        const body = parse(options.schemas?.body, rawBody, 'body') as TBody;
        const query = parse(options.schemas?.query, rawQuery, 'query') as TQuery;
        const params = parse(options.schemas?.params, rawParams, 'params') as TParams;

        // Collected during the handler, merged into the response below.
        // Multiple Set-Cookie values are preserved as separate entries.
        const extraHeaders: [string, string][] = [];

        const ctx: RouteContext<TBody, TQuery, TParams> = {
          req,
          body,
          query,
          params,
          principal,
          requestId,
          setHeader: (name, value) => extraHeaders.push([name, value]),
        };

        /* ---------- execution (optionally idempotent) ---------- */
        let result: TResult;
        let replayed = false;

        if (options.idempotency) {
          const key = req.headers.get('idempotency-key');
          if (!key || key.length < 8 || key.length > 255) {
            throw AppError.validation(
              'An Idempotency-Key header (8–255 characters) is required for this operation.'
            );
          }
          /*
           * The cast is deliberate and narrow.
           *
           * `withIdempotency` requires a JSON-safe value because the replay
           * comes back parsed from JSONB, and `route()` does not constrain
           * `TResult` — doing so would be correct but currently fails in six
           * unrelated routes that return raw rows carrying `Date`s. Those are
           * imprecise types rather than live bugs: a non-idempotent route
           * serialises the same way every time, so there is no asymmetry to
           * trip over. See docs/HANDOFF-DEV-2026-12-15.md.
           *
           * Every route that declares `idempotency` today returns scalars
           * (ids, slugs, versions, statuses). If you add one that returns a
           * Date, serialise it first — this cast will not save you.
           */
          const outcome = await withIdempotency<TResult & JsonSafe>(
            {
              scope: options.idempotency.scope,
              key,
              userId: principal?.userId,
              payload: rawBody ?? rawQuery,
            },
            async () => ({ value: (await handler(ctx)) as TResult & JsonSafe })
          );
          result = outcome.value;
          replayed = outcome.status === 'replayed';
        } else {
          result = await handler(ctx);
        }

        log().info('http.request', {
          method: req.method,
          path: url.pathname,
          status: options.status ?? 200,
          durationMs: Date.now() - started,
          userId: principal?.userId,
          replayed,
        });

        const response = success(result, {
          status: options.status ?? 200,
          headers: { ...rlHeaders, 'x-request-id': requestId, ...(replayed ? { 'idempotent-replay': 'true' } : {}) },
        });

        // `append`, not `set`: a request may legitimately set more than one
        // cookie, and `set` would silently keep only the last.
        for (const [name, value] of extraHeaders) response.headers.append(name, value);

        return response;
      } catch (e) {
        const appError = toAppError(e);
        const url = new URL(req.url);

        // 5xx is our fault and gets a stack; 4xx is the caller's and does not.
        const level = appError.status >= 500 ? 'error' : 'warn';
        log()[level]('http.error', {
          method: req.method,
          path: url.pathname,
          status: appError.status,
          code: appError.code,
          durationMs: Date.now() - started,
          error: appError.status >= 500 ? appError : appError.message,
        });

        return failure(appError, { ...rlHeaders, 'x-request-id': requestId });
      }
    });
  };
}

function parse<T>(schema: z.ZodType<T> | undefined, value: unknown, where: string): T | undefined {
  if (!schema) return undefined;
  const result = schema.safeParse(value);
  if (!result.success) {
    throw AppError.validation(`Invalid ${where}`, {
      issues: result.error.issues.map((i) => ({
        path: i.path.join('.'),
        message: i.message,
        code: i.code,
      })),
    });
  }
  return result.data;
}

export { POLICIES };
