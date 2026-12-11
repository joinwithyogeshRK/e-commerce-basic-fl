import { z } from 'zod';

/**
 * Environment contract.
 *
 * Validated once, at module load, so a misconfigured deployment fails at
 * startup with a precise message instead of at 3am inside a request handler.
 * Nothing in the app reads `process.env` directly — everything imports `env`.
 */

const bool = z
  .union([z.boolean(), z.enum(['true', 'false', '1', '0'])])
  .transform((v) => v === true || v === 'true' || v === '1');

const serverSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  APP_ENV: z.enum(['local', 'test', 'staging', 'production']).default('local'),

  /**
   * Postgres connection string.
   * Neon in staging/production, a local container in development and test.
   */
  DATABASE_URL: z.string().url().optional(),

  /** Pooled vs direct connection — direct is required for migrations. */
  DATABASE_URL_UNPOOLED: z.string().url().optional(),

  /** Which driver to use. `neon` speaks WebSocket; `node` speaks TCP. */
  DB_DRIVER: z.enum(['neon', 'node']).default('node'),

  DB_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
  DB_STATEMENT_TIMEOUT_MS: z.coerce.number().int().min(100).default(10_000),

  /** 32+ byte secret used to derive session and CSRF token HMACs. */
  AUTH_SECRET: z.string().min(32).optional(),
  SESSION_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(30),

  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  LOG_PRETTY: bool.default(false),

  /** Error tracking. Absent means errors stay in structured logs only. */
  SENTRY_DSN: z.string().url().optional(),

  RATE_LIMIT_ENABLED: bool.default(true),

  /**
   * SMS delivery. Only the `console` adapter is implemented today; it logs
   * instead of sending and refuses to run in production, so a production
   * deployment must register a real provider before authentication works.
   */
  SMS_PROVIDER: z.string().min(1).default('console'),
  OTP_TTL_SECONDS: z.coerce.number().int().min(60).max(900).default(300),
  OTP_MAX_ATTEMPTS: z.coerce.number().int().min(3).max(10).default(5),
  OTP_RESEND_COOLDOWN_SECONDS: z.coerce.number().int().min(15).max(300).default(60),
  /** Fallback region for numbers typed without a country code. */
  DEFAULT_PHONE_COUNTRY: z.string().length(2).default('IN'),

  /** Shared secret the cron scheduler presents to /api/v1/jobs/run. */
  JOB_RUNNER_TOKEN: z.string().min(16).optional(),
});

export type ServerEnv = z.infer<typeof serverSchema>;

function load(): ServerEnv {
  const parsed = serverSchema.safeParse(process.env);

  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `  ${i.path.join('.') || '(root)'}: ${i.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }

  const e = parsed.data;

  // Cross-field rules that a flat schema cannot express.
  if (e.APP_ENV === 'production' || e.APP_ENV === 'staging') {
    const missing: string[] = [];
    if (!e.DATABASE_URL) missing.push('DATABASE_URL');
    if (!e.AUTH_SECRET) missing.push('AUTH_SECRET');
    // The console adapter logs codes instead of sending them. Allowing it in
    // production would mean nobody can sign in, discovered only in the wild.
    if (e.SMS_PROVIDER === 'console') {
      throw new Error(
        `SMS_PROVIDER="console" is a development adapter and cannot be used when APP_ENV=${e.APP_ENV}. ` +
          'Register a real SMS provider in core/sms/index.ts and set SMS_PROVIDER.'
      );
    }
    if (missing.length) {
      throw new Error(
        `Missing required environment variables for APP_ENV=${e.APP_ENV}: ${missing.join(', ')}`
      );
    }
  }

  return e;
}

export const env = load();

export const isProduction = env.APP_ENV === 'production';
export const isTest = env.APP_ENV === 'test' || env.NODE_ENV === 'test';

/** Throws if the database has not been configured — call at the data layer edge. */
export function requireDatabaseUrl(): string {
  if (!env.DATABASE_URL) {
    throw new Error(
      'DATABASE_URL is not set. Copy .env.example to .env.local and point it at a Postgres instance.'
    );
  }
  return env.DATABASE_URL;
}

export function requireAuthSecret(): string {
  if (!env.AUTH_SECRET) {
    throw new Error('AUTH_SECRET is not set. Generate one with: openssl rand -base64 48');
  }
  return env.AUTH_SECRET;
}
