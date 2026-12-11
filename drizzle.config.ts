import { config as loadEnv } from 'dotenv';
import { defineConfig } from 'drizzle-kit';

// Next loads .env.local automatically; drizzle-kit runs outside Next, so the
// same precedence (.env.local overrides .env) is reproduced explicitly here.
loadEnv({ path: '.env.local' });
loadEnv({ path: '.env' });

/**
 * Migrations always run over a DIRECT (unpooled) connection. A pooler in
 * transaction mode cannot hold the session-level advisory locks and DDL
 * session state that migrations depend on.
 */
const url = process.env.DATABASE_URL_UNPOOLED ?? process.env.DATABASE_URL;

if (!url) {
  throw new Error('DATABASE_URL (or DATABASE_URL_UNPOOLED) is required to run drizzle-kit.');
}

export default defineConfig({
  schema: './core/db/schema.ts',
  out: './drizzle',
  dialect: 'postgresql',
  casing: 'snake_case',
  dbCredentials: { url },
  strict: true,
  verbose: true,
});
