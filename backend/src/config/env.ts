import 'dotenv/config';
import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  DATABASE_URL: z.string().url(),
  // Hosted Postgres (Supabase/Neon) needs TLS; local docker Postgres does not.
  DATABASE_SSL: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  JWT_EXPIRES_IN: z.string().default('7d'),
  CORS_ORIGIN: z.string().default('http://localhost:3000'),
  // Secure cookies need HTTPS. Defaults to true in production; set false for plain-http docker.
  COOKIE_SECURE: z.enum(['true', 'false']).optional(),

  // AI providers (needed from Phase 2 onwards)
  // 'openai' for real use. 'fake' is a deterministic offline embedder for tests only.
  EMBEDDING_PROVIDER: z.enum(['openai', 'fake']).default('openai'),
  OPENAI_API_KEY: z.string().optional(),
  EMBEDDING_MODEL: z.string().default('text-embedding-3-small'),
  // Answers. 'fake' is a deterministic offline model for tests only (refused in production).
  LLM_PROVIDER: z.enum(['openai', 'fake']).default('openai'),
  // Pick a small, cheap chat model from OpenAI's pricing page. Changeable without code changes.
  OPENAI_CHAT_MODEL: z.string().default('gpt-4.1-mini'),

  // Retrieval / answering
  RETRIEVAL_TOP_K: z.coerce.number().int().min(1).max(20).default(8),
  // Below this cosine similarity (and with no all-words keyword match) we refuse without
  // calling the LLM. Model-specific: tune with the eval set after changing EMBEDDING_MODEL.
  RETRIEVAL_MIN_SIMILARITY: z.coerce.number().min(0).max(1).default(0.2),
  CHAT_DAILY_QUESTION_LIMIT: z.coerce.number().int().positive().default(200),

  // Original files: 'local' disk (dev), 'postgres' (production: same DB, nothing else to set up),
  // or 'supabase' Storage (optional; not exercised by the test suite).
  STORAGE_DRIVER: z.enum(['local', 'postgres', 'supabase']).default('local'),
  LOCAL_STORAGE_DIR: z.string().default('./storage'),
  SUPABASE_URL: z.string().optional(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().optional(),
  SUPABASE_BUCKET: z.string().default('documents'),

  // Number of proxies in front of Express whose X-Forwarded-For entries we trust.
  // Docker: 0 (Next proxy adds none). Render behind Vercel: verify with GET /api/health -> clientIp.
  TRUST_PROXY: z.coerce.number().int().min(0).default(1),
  RATE_LIMIT_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),

  // Database pool. Hosted poolers (Supabase) drop idle connections, so keep idle ones short-lived.
  DB_POOL_MAX: z.coerce.number().int().positive().default(10),
  DB_IDLE_TIMEOUT_MS: z.coerce.number().int().positive().default(30_000),
  DB_CONNECTION_TIMEOUT_MS: z.coerce.number().int().positive().default(10_000),
  DB_STATEMENT_TIMEOUT_MS: z.coerce.number().int().positive().default(60_000),

  // Abuse / spend protection. These do not depend on the client IP, which can be spoofed
  // if the API is reachable without going through the trusted proxy.
  LOGIN_EMAIL_LIMIT_PER_HOUR: z.coerce.number().int().positive().default(20), // per account, any IP
  SIGNUP_LIMIT_PER_IP_PER_HOUR: z.coerce.number().int().positive().default(20),
  GLOBAL_SIGNUPS_PER_DAY: z.coerce.number().int().positive().default(200), // whole site
  UPLOAD_LIMIT_PER_USER_PER_HOUR: z.coerce.number().int().positive().default(60),
  CHAT_LIMIT_PER_USER_PER_MINUTE: z.coerce.number().int().positive().default(20),
  GLOBAL_DAILY_QUESTION_LIMIT: z.coerce.number().int().positive().default(2000), // whole site
  MAX_DOCUMENTS_PER_USER: z.coerce.number().int().positive().default(50),

  // Outbound AI calls
  OPENAI_TIMEOUT_MS: z.coerce.number().int().positive().default(60_000),

  // Limits (protect the API bill)
  MAX_UPLOAD_MB: z.coerce.number().positive().default(20),
  MAX_PAGES: z.coerce.number().int().positive().default(300),
  MAX_FILES_PER_UPLOAD: z.coerce.number().int().positive().default(10),

  // Background ingestion worker (runs inside the API process)
  WORKER_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  WORKER_POLL_MS: z.coerce.number().int().positive().default(2000),
  // A job still RUNNING after this long is assumed dead (crash, restart) and retried or failed.
  STALE_JOB_MINUTES: z.coerce.number().int().positive().default(10),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error('Invalid environment variables:');
  for (const issue of parsed.error.issues) {
    console.error(`  ${issue.path.join('.')}: ${issue.message}`);
  }
  process.exit(1);
}

export const env = parsed.data;

// Fail fast on configurations that would silently break in production.
if (env.NODE_ENV === 'production' && (env.EMBEDDING_PROVIDER === 'fake' || env.LLM_PROVIDER === 'fake')) {
  console.error('The fake embedding/LLM providers are for tests only and cannot be used in production.');
  process.exit(1);
}
if (env.STORAGE_DRIVER === 'supabase' && (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY)) {
  console.error('STORAGE_DRIVER=supabase needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.');
  process.exit(1);
}
export const isProd = env.NODE_ENV === 'production';
export const cookieSecure = env.COOKIE_SECURE ? env.COOKIE_SECURE === 'true' : isProd;
