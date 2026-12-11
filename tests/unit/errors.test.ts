import { describe, expect, it } from 'vitest';
import { AppError, toAppError } from '@/core/errors/app-error';
import { isRetryableDbError } from '@/core/db/transaction';

describe('error taxonomy', () => {
  it('maps every code to the correct HTTP status', () => {
    expect(AppError.validation('x').status).toBe(422);
    expect(AppError.unauthenticated().status).toBe(401);
    expect(AppError.forbidden().status).toBe(403);
    expect(AppError.notFound('Order').status).toBe(404);
    expect(AppError.conflict('x').status).toBe(409);
    expect(AppError.insufficientStock().status).toBe(409);
    expect(AppError.internal('boom').status).toBe(500);
  });

  it('never leaks an internal message to a client', () => {
    const e = AppError.internal('connection string postgres://user:pw@host failed');
    expect(e.publicMessage).toBe('Something went wrong on our side.');
    expect(e.publicMessage).not.toContain('postgres://');
  });

  it('marks only genuinely retryable codes as retryable', () => {
    expect(new AppError('DEPENDENCY_UNAVAILABLE', 'x').retryable).toBe(true);
    expect(new AppError('RATE_LIMITED', 'x').retryable).toBe(true);
    // A conflict means the request was wrong, not unlucky — retrying it blindly
    // would duplicate business operations.
    expect(AppError.conflict('x').retryable).toBe(false);
    expect(AppError.validation('x').retryable).toBe(false);
    expect(AppError.internal('x').retryable).toBe(false);
  });

  it('normalises unknown throwables without losing the cause', () => {
    const e = toAppError(new TypeError('bad'));
    expect(e.code).toBe('INTERNAL');
    expect(e.cause).toBeInstanceOf(TypeError);
    expect(toAppError('a string').code).toBe('INTERNAL');
  });

  it('retries only transaction-rollback SQLSTATEs', () => {
    expect(isRetryableDbError({ code: '40001' })).toBe(true); // serialization_failure
    expect(isRetryableDbError({ code: '40P01' })).toBe(true); // deadlock_detected
    expect(isRetryableDbError({ code: '23505' })).toBe(false); // unique_violation
    expect(isRetryableDbError({ code: '23514' })).toBe(false); // check_violation
    expect(isRetryableDbError({ code: '57014' })).toBe(false); // query_canceled
    expect(isRetryableDbError(new Error('network'))).toBe(false);
  });
});
