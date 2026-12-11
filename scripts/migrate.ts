/**
 * Migration runner.
 *
 * Always uses a DIRECT connection: a transaction-mode pooler cannot hold the
 * session state and advisory locks that DDL migrations rely on. Drizzle wraps
 * each migration file in a transaction and records it in `drizzle.__migrations`,
 * so re-running is safe and partially-applied files cannot occur.
 */
import '@/core/config/load-env';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Pool } from 'pg';

async function main() {
  const url = process.env.DATABASE_URL_UNPOOLED ?? process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL_UNPOOLED or DATABASE_URL must be set');

  const pool = new Pool({ connectionString: url, max: 1 });
  const db = drizzle(pool);

  const started = Date.now();
  console.log(`[migrate] applying migrations to ${redact(url)}`);
  await migrate(db, { migrationsFolder: './drizzle' });
  console.log(`[migrate] complete in ${Date.now() - started}ms`);

  await pool.end();
}

function redact(url: string) {
  return url.replace(/\/\/([^:]+):([^@]+)@/, '//$1:***@');
}

main().catch((e) => {
  console.error('[migrate] FAILED', e);
  process.exit(1);
});
