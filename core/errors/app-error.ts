/**
 * A single typed error hierarchy for the whole application.
 *
 * Every layer throws these; the HTTP boundary is the only place that turns
 * them into status codes. That keeps domain code free of transport concerns
 * and guarantees no raw Postgres error ever reaches a client.
 */

export type ErrorCode =
  | 'VALIDATION_FAILED'
  | 'UNAUTHENTICATED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'INSUFFICIENT_STOCK'
  | 'RATE_LIMITED'
  | 'IDEMPOTENCY_KEY_REUSED'
  | 'PRECONDITION_FAILED'
  | 'DEPENDENCY_UNAVAILABLE'
  | 'INTERNAL';

const STATUS: Record<ErrorCode, number> = {
  VALIDATION_FAILED: 422,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  INSUFFICIENT_STOCK: 409,
  RATE_LIMITED: 429,
  IDEMPOTENCY_KEY_REUSED: 409,
  PRECONDITION_FAILED: 412,
  DEPENDENCY_UNAVAILABLE: 503,
  INTERNAL: 500,
};

/** Codes where an automatic client retry is safe and potentially useful. */
const RETRYABLE: ReadonlySet<ErrorCode> = new Set<ErrorCode>([
  'DEPENDENCY_UNAVAILABLE',
  'RATE_LIMITED',
]);

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly details?: unknown;
  /** Safe to show a user. Internal errors deliberately carry a generic message. */
  readonly publicMessage: string;
  readonly retryable: boolean;

  constructor(
    code: ErrorCode,
    message: string,
    options: { details?: unknown; cause?: unknown; publicMessage?: string } = {}
  ) {
    super(message, { cause: options.cause });
    this.name = 'AppError';
    this.code = code;
    this.status = STATUS[code];
    this.details = options.details;
    this.retryable = RETRYABLE.has(code);
    this.publicMessage =
      options.publicMessage ??
      (code === 'INTERNAL' ? 'Something went wrong on our side.' : message);
  }

  static validation(message: string, details?: unknown) {
    return new AppError('VALIDATION_FAILED', message, { details });
  }
  static unauthenticated(message = 'Authentication required.') {
    return new AppError('UNAUTHENTICATED', message);
  }
  static forbidden(message = 'You do not have access to this resource.') {
    return new AppError('FORBIDDEN', message);
  }
  static notFound(resource: string) {
    return new AppError('NOT_FOUND', `${resource} not found.`);
  }
  static conflict(message: string, details?: unknown) {
    return new AppError('CONFLICT', message, { details });
  }
  static insufficientStock(details?: unknown) {
    return new AppError('INSUFFICIENT_STOCK', 'Not enough stock available.', { details });
  }
  static internal(message: string, cause?: unknown) {
    return new AppError('INTERNAL', message, { cause });
  }
}

export function isAppError(e: unknown): e is AppError {
  return e instanceof AppError;
}

/** Normalises anything thrown into an AppError without losing the cause. */
export function toAppError(e: unknown): AppError {
  if (isAppError(e)) return e;
  if (e instanceof Error) return AppError.internal(e.message, e);
  return AppError.internal('Unknown error', e);
}
