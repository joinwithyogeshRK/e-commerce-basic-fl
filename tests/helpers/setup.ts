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
});
