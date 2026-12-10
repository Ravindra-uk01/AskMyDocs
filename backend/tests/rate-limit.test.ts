import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// Rate limiting is off for the other suites; this file turns it on before the app loads.
process.env.RATE_LIMIT_ENABLED = 'true';

let app: import('express').Express;
let cleanup: () => Promise<void>;

beforeAll(async () => {
  const helpers = await import('./helpers');
  const { pool } = await import('../src/db/client');
  app = helpers.app;
  cleanup = async () => {
    await helpers.deleteTestUsers();
    await pool.end();
  };
});

afterAll(async () => cleanup());

describe('login rate limit', () => {
  it('blocks the 11th attempt on one account but not other accounts from the same IP', async () => {
    const target = 'target-ratelimit@test.local';
    for (let i = 0; i < 10; i++) {
      const res = await request(app).post('/api/auth/login').send({ email: target, password: 'guess-' + i });
      expect(res.status).toBe(401);
    }
    const blocked = await request(app).post('/api/auth/login').send({ email: target, password: 'guess-x' });
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('RATE_LIMITED');

    // Same email in different case is the same bucket.
    const upper = await request(app).post('/api/auth/login').send({ email: target.toUpperCase(), password: 'x' });
    expect(upper.status).toBe(429);

    // Another user on the same IP (e.g. everyone behind the Next.js proxy) is unaffected.
    const other = await request(app).post('/api/auth/login').send({ email: 'someone-else@test.local', password: 'x' });
    expect(other.status).toBe(401);
  });
});
