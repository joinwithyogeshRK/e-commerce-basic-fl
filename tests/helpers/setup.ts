import { config as loadEnv } from 'dotenv';

loadEnv({ path: '.env.test' });
loadEnv({ path: '.env.local' });
loadEnv({ path: '.env' });

// NODE_ENV is typed readonly by @types/node; assign through the record.
Object.assign(process.env, {
  APP_ENV: 'test',
  NODE_ENV: 'test',
  LOG_LEVEL: process.env.TEST_LOG_LEVEL ?? 'error',
  RATE_LIMIT_ENABLED: process.env.RATE_LIMIT_ENABLED ?? 'true',

  // `core/config/env.ts` validates once at import, so provider credentials
  // must exist before any test module loads. These are obviously-fake values
  // used only to exercise the adapter; `fetch` is stubbed in those tests, so
  // nothing leaves the machine and no SMS credit is ever spent.
  SMS_PROVIDER: 'mock',
  SMS_MOCK_MODE: 'true',
  FAST2SMS_API_KEY: 'test_key_abcdefghijklmnop',
  FAST2SMS_SENDER_ID: 'FSTSMS',
  FAST2SMS_MESSAGE_ID: '111111',
  SMS_WEBHOOK_TOKEN: 'test_webhook_token_0123456789abcdef',
});
