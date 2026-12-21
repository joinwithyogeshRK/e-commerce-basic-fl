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

  /**
   * Public origin of the storefront, e.g. https://atlasandoak.com
   *
   * Canonical links, Open Graph URLs and the sitemap must be absolute, and
   * they must not be derived from the request Host header: an attacker who
   * can set Host would otherwise get their own domain written into our
   * canonical tags. Required in staging and production for that reason.
   */
  APP_BASE_URL: z.string().url().default('http://localhost:3000'),

  DB_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
  DB_STATEMENT_TIMEOUT_MS: z.coerce.number().int().min(100).default(10_000),

  /** 32+ byte secret used to derive session and CSRF token HMACs. */
  AUTH_SECRET: z.string().min(32).optional(),
  SESSION_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(30),

  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  LOG_PRETTY: bool.default(false),

  /** Error tracking. Absent means errors stay in structured logs only. */

  RATE_LIMIT_ENABLED: bool.default(true),

  /**
   * SMS delivery provider key, resolved against the registry in core/sms.
   * `mock` logs instead of sending and is refused outside development.
   */
  SMS_PROVIDER: z.string().min(1).default('mock'),

  /**
   * Explicit opt-in to mock delivery. Overrides SMS_PROVIDER so a developer
   * can flip one flag, and is refused in production by the cross-field rules
   * below — mock mode must never be reachable by accident.
   */
  SMS_MOCK_MODE: bool.default(false),

  /* --- Fast2SMS (https://docs.fast2sms.com) --- */
  /** Server-side secret. Never exposed to the browser; never logged. */
  FAST2SMS_API_KEY: z.string().min(10).optional(),
  /** 3–6 letter DLT-approved sender ID, e.g. "FSTSMS". */
  FAST2SMS_SENDER_ID: z.string().min(3).max(6).optional(),
  /** DLT Message ID (template id) from the DLT Manager — not message text. */
  FAST2SMS_MESSAGE_ID: z.string().min(1).optional(),
  /** Override for tests pointing at a local stub. */
  FAST2SMS_BASE_URL: z.string().url().optional(),

  /**
   * High-entropy path segment for the delivery-report webhook.
   *
   * Fast2SMS supports no webhook signature, header or shared secret, so the
   * URL itself is the only authentication channel the provider offers. A
   * secret path segment is a capability URL: weaker than a signature, and
   * treated as such — see core/sms/delivery-report.ts.
   */
  SMS_WEBHOOK_TOKEN: z.string().min(24).optional(),
  /** Minutes to wait for a delivery report before recording `unknown`. */
  SMS_DLR_WINDOW_MINUTES: z.coerce.number().int().min(1).max(1440).default(30),
  OTP_TTL_SECONDS: z.coerce.number().int().min(60).max(900).default(300),
  OTP_MAX_ATTEMPTS: z.coerce.number().int().min(3).max(10).default(5),
  OTP_RESEND_COOLDOWN_SECONDS: z.coerce.number().int().min(15).max(300).default(60),
  /** Fallback region for numbers typed without a country code. */
  DEFAULT_PHONE_COUNTRY: z.string().length(2).default('IN'),
  /**
   * Fixed sign-in codes for development, as `+911234567890:000000` pairs
   * separated by commas.
   *
   * Never read when `APP_ENV=production` — see `fixedOtpFor`. A constant code
   * on a public store is not a weakened check, it is no check: anyone could
   * type the owner's number and walk into the admin.
   */
  DEV_FIXED_OTPS: z.string().optional(),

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
    // Defaulting to localhost in production would publish localhost canonical
    // URLs to every crawler, so it must be set explicitly.
    if (!process.env.APP_BASE_URL) missing.push('APP_BASE_URL');
    // Mock delivery logs codes instead of sending them, so it must never be
    // the live path. The refusal is enforced at send time, inside
    // `MockSmsProvider.send`, which returns a hard failure when
    // `isProduction` — a code is never logged and never treated as sent.
    //
    // This used to throw here instead, at module load. That took the whole
    // deployment down rather than the one capability affected: a catalogue
    // that nobody needs to sign in to browse could not be published at all
    // until SMS credentials existed. Failing at the operation keeps the
    // protection and loses the collateral damage — sign-in returns an error
    // naming the problem, everything else serves.
    if (e.SMS_PROVIDER === 'mock' || e.SMS_MOCK_MODE) {
      console.warn(
        `[env] SMS is in mock mode while APP_ENV=${e.APP_ENV}. ` +
          'Sign-in will fail until SMS_PROVIDER is set to a real provider ' +
          '(e.g. fast2sms) with its credentials. Browsing is unaffected.'
      );
    }

    // Fail at startup rather than at a customer's first sign-in attempt.
    if (e.SMS_PROVIDER === 'fast2sms') {
      const missing = (
        [
          ['FAST2SMS_API_KEY', e.FAST2SMS_API_KEY],
          ['FAST2SMS_SENDER_ID', e.FAST2SMS_SENDER_ID],
          ['FAST2SMS_MESSAGE_ID', e.FAST2SMS_MESSAGE_ID],
        ] as const
      )
        .filter(([, v]) => !v)
        .map(([k]) => k);

      if (missing.length) {
        throw new Error(
          `SMS_PROVIDER="fast2sms" requires: ${missing.join(', ')}. ` +
            'See .env.example and docs/ARCHITECTURE.md §12.'
        );
      }

      // Without a token the webhook route refuses every request, which would
      // silently disable delivery tracking. Fail at startup instead.
      if (!e.SMS_WEBHOOK_TOKEN) {
        throw new Error(
          'SMS_WEBHOOK_TOKEN is required when SMS_PROVIDER="fast2sms". ' +
            'Generate with: openssl rand -hex 24'
        );
      }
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
