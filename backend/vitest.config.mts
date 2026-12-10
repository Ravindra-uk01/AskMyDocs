import { defineConfig } from 'vitest/config';

// Tests run against a separate database (askmydocs_test) so they never touch dev data.
// tests/global-setup.ts creates it if needed and applies the migrations.
const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://askmydocs:askmydocs@localhost:5432/askmydocs_test';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    globalSetup: ['tests/global-setup.ts'],
    env: {
      NODE_ENV: 'test',
      DATABASE_URL: TEST_DATABASE_URL,
      DATABASE_SSL: 'false',
      JWT_SECRET: 'test-secret-that-is-at-least-32-characters-long',
      COOKIE_SECURE: 'false',
      RATE_LIMIT_ENABLED: 'false', // the dedicated rate-limit test turns it on itself
      EMBEDDING_PROVIDER: 'fake', // deterministic, offline; no API key or cost in tests
      WORKER_ENABLED: 'false', // tests run jobs explicitly with processNextJob()
      STORAGE_DRIVER: 'local',
      LOCAL_STORAGE_DIR: './.test-storage',
    },
    fileParallelism: false, // one shared database
    testTimeout: 20_000,
  },
});
