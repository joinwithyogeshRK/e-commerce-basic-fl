import { env, isProduction } from '../config/env';

/**
 * Structured logging behind a narrow interface.
 *
 * Deliberately zero-dependency: this module is imported by code that runs in
 * the Node runtime, in route handlers, in scripts and in tests. pino is the
 * obvious production choice, but its transport/worker model needs bundler
 * configuration in Next and does not run in the Edge runtime. The interface
 * below is the seam — swapping the sink for pino or an OTel exporter is a
 * change to `emit`, not to the 100+ call sites.
 */

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LEVELS: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const threshold = LEVELS[env.LOG_LEVEL];

/** Keys that must never reach a log sink, at any depth. */
const REDACTED = new Set([
  'password',
  'passwordhash',
  'password_hash',
  'token',
  'sessiontoken',
  'session_token',
  'accesstoken',
  'refreshtoken',
  'authorization',
  'cookie',
  'secret',
  'apikey',
  'api_key',
  'cardnumber',
  'card_number',
  'cvc',
  'cvv',
  'otp',
]);

function scrub(value: unknown, depth = 0): unknown {
  if (depth > 6 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => scrub(v, depth + 1));
  if (value instanceof Error) {
    return { name: value.name, message: value.message, stack: isProduction ? undefined : value.stack };
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = REDACTED.has(k.toLowerCase()) ? '[redacted]' : scrub(v, depth + 1);
  }
  return out;
}

export type LogContext = Record<string, unknown>;

function emit(level: LogLevel, message: string, context?: LogContext) {
  if (LEVELS[level] < threshold) return;

  const record = {
    level,
    time: new Date().toISOString(),
    env: env.APP_ENV,
    msg: message,
    ...(context ? (scrub(context) as LogContext) : {}),
  };

  const line = env.LOG_PRETTY ? prettify(record) : JSON.stringify(record);
  // eslint-disable-next-line no-console
  (level === 'error' ? console.error : level === 'warn' ? console.warn : console.log)(line);
}

function prettify(r: Record<string, unknown>): string {
  const { level, time, msg, ...rest } = r;
  const keys = Object.keys(rest).filter((k) => k !== 'env');
  const tail = keys.length ? ` ${keys.map((k) => `${k}=${JSON.stringify(rest[k])}`).join(' ')}` : '';
  return `${String(time).slice(11, 23)} ${String(level).toUpperCase().padEnd(5)} ${msg}${tail}`;
}

export interface Logger {
  debug(message: string, context?: LogContext): void;
  info(message: string, context?: LogContext): void;
  warn(message: string, context?: LogContext): void;
  error(message: string, context?: LogContext): void;
  child(bindings: LogContext): Logger;
}

function make(bindings: LogContext = {}): Logger {
  return {
    debug: (m, c) => emit('debug', m, { ...bindings, ...c }),
    info: (m, c) => emit('info', m, { ...bindings, ...c }),
    warn: (m, c) => emit('warn', m, { ...bindings, ...c }),
    error: (m, c) => emit('error', m, { ...bindings, ...c }),
    child: (b) => make({ ...bindings, ...b }),
  };
}

export const logger = make();
