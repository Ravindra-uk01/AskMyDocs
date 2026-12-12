import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { env } from '../config/env';
import * as schema from './schema';

export const pool = new Pool({
  connectionString: env.DATABASE_URL,
  max: env.DB_POOL_MAX,
  idleTimeoutMillis: env.DB_IDLE_TIMEOUT_MS,
  connectionTimeoutMillis: env.DB_CONNECTION_TIMEOUT_MS,
  statement_timeout: env.DB_STATEMENT_TIMEOUT_MS,
  keepAlive: true,
  ssl: env.DATABASE_SSL ? { rejectUnauthorized: false } : undefined,
});

// An idle pooled connection can be dropped by the server or a pooler (Supabase does this).
// Without a listener, Node treats the pool's 'error' event as uncaught and exits the process.
// pg discards the dead client; the next query simply opens a new connection.
pool.on('error', (err) => {
  console.error('[pg pool] idle client error:', err.message);
});

export const db = drizzle(pool, { schema });
export type DB = typeof db;
export type Tx = Parameters<Parameters<DB['transaction']>[0]>[0];
