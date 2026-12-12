import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// Rate limiting is off for the other suites; this file turns it on before the app loads.
process.env.RATE_LIMIT_ENABLED = 'true';
process.env.GLOBAL_SIGNUPS_PER_DAY = '3';
process.env.GLOBAL_DAILY_QUESTION_LIMIT = '2';
process.env.LOGIN_EMAIL_LIMIT_PER_HOUR = '12';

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

describe('limits that do not depend on the client IP', () => {
  it('guessing one account is capped even when every request claims a different IP', async () => {
    // TRUST_PROXY=2 behind a spoofable header means req.ip can be chosen by the caller.
    const target = 'spoof-target@test.local';
    let blockedAt = 0;
    for (let i = 1; i <= 14 && !blockedAt; i++) {
      const res = await request(app)
        .post('/api/auth/login')
        .set('X-Forwarded-For', `203.0.113.${i}`)
        .send({ email: target, password: 'guess-' + i });
      if (res.status === 429) blockedAt = i;
      else expect(res.status).toBe(401);
    }
    expect(blockedAt).toBe(13); // LOGIN_EMAIL_LIMIT_PER_HOUR=12
  });

  it('a global daily sign-up cap stops mass account creation, whatever the IPs', async () => {
    const { count } = await import('drizzle-orm');
    const { db } = await import('../src/db/client');
    const { users } = await import('../src/db/schema');
    const [{ n }] = await db.select({ n: count() }).from(users);
    const room = Math.max(0, 3 - n);
    const signup = (i: number) =>
      request(app)
        .post('/api/auth/signup')
        .set('X-Forwarded-For', `198.51.100.${i}`)
        .send({ name: 'Cap', email: `cap-${i}-${Date.now()}@test.local`, password: 'correct-horse-battery' });
    for (let i = 0; i < room; i++) expect((await signup(i)).status).toBe(201);
    const res = await signup(99);
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('SIGNUPS_PAUSED');
  });

  it('a global daily question cap applies across all users', async () => {
    const { signupUser } = await import('./helpers');
    const a = await signupUser('capa').catch(() => null);
    // Sign-ups are capped above, so reuse an existing user if creating one is refused.
    const { db } = await import('../src/db/client');
    const { users } = await import('../src/db/schema');
    const { signToken, AUTH_COOKIE } = await import('../src/services/auth/token').then((m) => ({ ...m, signToken: m.signToken }));
    const [u] = await db.select({ id: users.id }).from(users).limit(1);
    const cookie = a?.cookie ?? `${AUTH_COOKIE}=${signToken(u.id)}`;
    const statuses: number[] = [];
    let body: { error?: { code?: string } } = {};
    for (let i = 0; i < 4; i++) {
      const res = await request(app).post('/api/chat').set('Cookie', cookie).send({ question: `question number ${i}` });
      statuses.push(res.status);
      if (res.status === 429) body = res.body;
    }
    expect(statuses).toContain(429);
    expect(body.error?.code).toBe('GLOBAL_QUOTA');
  });
});
