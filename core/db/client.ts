import { drizzle as drizzleNode, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { drizzle as drizzleNeon, type NeonDatabase } from 'drizzle-orm/neon-serverless';
import { Pool as NodePool } from 'pg';
import { Pool as NeonPool, neonConfig } from '@neondatabase/serverless';
import ws from 'ws';
import * as schema from './schema';
import { env, requireDatabaseUrl } from '../config/env';
import { logger } from '../observability/logger';
import { withConnectRetry } from './connect-retry';

/**
 * Database client.
 *
 * Driver choice is deliberate and load-bearing:
 *
 *   neon-http  — one HTTP round trip per statement. Lowest latency for single
 *                reads, but it CANNOT run multi-statement transactions. Using
 *                it would make `BEGIN … SELECT FOR UPDATE … COMMIT` impossible,
 *                which is exactly what inventory and order creation require.
 *                It is therefore not used anywhere in this application.
 *
 *   neon-serverless (WebSocket Pool) — real sessions, real transactions, real
 *                row locks. This is the production driver.
 *
 *   node-postgres — the same Drizzle API against a plain TCP Postgres, used
 *                for local development and the integration test suite so that
 *                concurrency tests exercise genuine Postgres semantics rather
 *                than a mock.
 *
 * Both branches are typed as `Database`, so no call site knows which is live.
 */

export type Database =
  | NodePgDatabase<typeof schema>
  | NeonDatabase<typeof schema>;

declare global {
  var __atlasDb: { db: Database; close: () => Promise<void> } | undefined;
}

function create(): { db: Database; close: () => Promise<void> } {
  const connectionString = requireDatabaseUrl();

  if (env.DB_DRIVER === 'neon') {
    neonConfig.webSocketConstructor = ws;
    const pool = withConnectRetry(new NeonPool({ connectionString, max: env.DB_POOL_MAX }));
    logger.info('database.connected', { driver: 'neon-serverless', poolMax: env.DB_POOL_MAX });
    return {
      db: drizzleNeon(pool, { schema, casing: 'snake_case' }),
      close: () => pool.end(),
    };
  }

  const pool = withConnectRetry(
    new NodePool({
      connectionString,
      max: env.DB_POOL_MAX,
      statement_timeout: env.DB_STATEMENT_TIMEOUT_MS,
      // Per ATTEMPT, not per request: `withConnectRetry` makes up to three.
      // Kept at 5s. Lowering it to 3s to fit more attempts into a serverless
      // budget made each attempt likelier to fail, and measurably so: a
      // production build that had been passing started failing to prerender
      // /sitemap.xml, where ~10 pooled connections race a waking compute at
      // once. A shorter fuse on a slow wake is not a faster wake.
      connectionTimeoutMillis: 5_000,
      idleTimeoutMillis: 30_000,
    })
  );

  pool.on('error', (e) => logger.error('database.pool_error', { error: e }));
  logger.info('database.connected', { driver: 'node-postgres', poolMax: env.DB_POOL_MAX });

  return {
    db: drizzleNode(pool, { schema, casing: 'snake_case' }),
    close: () => pool.end(),
  };
}

/**
 * Cached on globalThis so Next's dev-mode module reloading does not open a new
 * pool on every edit and exhaust Postgres connections.
 */
function instance() {
  if (!globalThis.__atlasDb) globalThis.__atlasDb = create();
  return globalThis.__atlasDb;
}

export const getDb = (): Database => instance().db;
export const closeDb = (): Promise<void> => instance().close();

/** Transaction helper — see core/db/transaction.ts for retry semantics. */
export type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];
export type Executor = Database | Tx;
