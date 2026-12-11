/**
 * Result type for expected, recoverable outcomes.
 *
 * Convention: services throw AppError for exceptional conditions and return
 * Result for outcomes the caller must branch on (out of stock, price changed).
 * This keeps control flow explicit where business rules demand a decision.
 */

export type Ok<T> = { ok: true; value: T };
export type Err<E> = { ok: false; error: E };
export type Result<T, E = import('./errors/app-error').AppError> = Ok<T> | Err<E>;

export const ok = <T>(value: T): Ok<T> => ({ ok: true, value });
export const err = <E>(error: E): Err<E> => ({ ok: false, error });

export function unwrap<T, E>(r: Result<T, E>): T {
  if (r.ok) return r.value;
  throw r.error;
}
