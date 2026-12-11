import { AsyncLocalStorage } from 'node:async_hooks';
import { correlationId } from '../ids';
import { logger, type Logger } from './logger';

/**
 * Per-request context propagated without threading arguments through every
 * function. Gives every log line and every audit row the same correlation id,
 * so one failed checkout can be traced across HTTP, service, repository and
 * background job boundaries.
 */

export type RequestContext = {
  requestId: string;
  correlationId: string;
  userId?: string;
  sellerId?: string;
  ip?: string;
  userAgent?: string;
  startedAt: number;
  logger: Logger;
};

const storage = new AsyncLocalStorage<RequestContext>();

export function runWithContext<T>(
  seed: Partial<Omit<RequestContext, 'logger' | 'startedAt'>>,
  fn: () => T
): T {
  const requestId = seed.requestId ?? correlationId();
  const corr = seed.correlationId ?? requestId;
  const ctx: RequestContext = {
    ...seed,
    requestId,
    correlationId: corr,
    startedAt: Date.now(),
    logger: logger.child({ requestId, correlationId: corr, userId: seed.userId }),
  };
  return storage.run(ctx, fn);
}

export function getContext(): RequestContext | undefined {
  return storage.getStore();
}

/** Context-aware logger; falls back to the root logger outside a request. */
export function log(): Logger {
  return storage.getStore()?.logger ?? logger;
}
