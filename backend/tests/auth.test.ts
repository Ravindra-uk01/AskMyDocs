import { eq } from 'drizzle-orm';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { db, pool } from '../src/db/client';
import { users } from '../src/db/schema';
import { AUTH_COOKIE } from '../src/services/auth/token';
import { app, deleteTestUsers, sessionCookie, signupUser, uniqueEmail } from './helpers';

afterAll(async () => {
  await deleteTestUsers();
  await pool.end();
});

describe('POST /api/auth/signup', () => {
  it('creates a user, sets an httpOnly session cookie and never returns the hash', async () => {
    const email = uniqueEmail('signup');
    const res = await request(app)
      .post('/api/auth/signup')
      .send({ name: 'Ravi', email, password: 'super-secret-1' });

    expect(res.status).toBe(201);
    expect(res.body.user).toMatchObject({ name: 'Ravi', email });
    expect(res.body.user).not.toHaveProperty('passwordHash');
    const cookie = (res.headers['set-cookie'] as unknown as string[]).join(';');
    expect(cookie).toContain(`${AUTH_COOKIE}=`);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
  });

  it('stores a bcrypt hash, not the password', async () => {
    const { user, password } = await signupUser('hash');
    const [row] = await db.select().from(users).where(eq(users.id, user.id));
    expect(row.passwordHash).not.toBe(password);
    expect(row.passwordHash).toMatch(/^\$2[aby]\$12\$/);
  });

  it('normalises email case and rejects duplicates (case-insensitive)', async () => {
    const { email } = await signupUser('dup');
    const res = await request(app)
      .post('/api/auth/signup')
      .send({ name: 'Dup', email: email.toUpperCase(), password: 'another-pass-1' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('CONFLICT');
  });

  it('validates input', async () => {
    const res = await request(app)
      .post('/api/auth/signup')
      .send({ name: '', email: 'not-an-email', password: 'short' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    const fields = res.body.error.details.map((d: { path: string[] }) => d.path[0]);
    expect(fields).toEqual(expect.arrayContaining(['name', 'email', 'password']));
  });
});

describe('POST /api/auth/login', () => {
  it('logs in with correct credentials', async () => {
    const { email, password } = await signupUser('login');
    const res = await request(app).post('/api/auth/login').send({ email, password });
    expect(res.status).toBe(200);
    expect(res.body.user.email).toBe(email);
    expect(sessionCookie(res)).toMatch(new RegExp(`^${AUTH_COOKIE}=`));
  });

  it('rejects a wrong password and an unknown email with the same message', async () => {
    const { email } = await signupUser('wrongpw');
    const wrongPw = await request(app).post('/api/auth/login').send({ email, password: 'nope-nope-nope' });
    const unknown = await request(app)
      .post('/api/auth/login')
      .send({ email: uniqueEmail('ghost'), password: 'nope-nope-nope' });

    expect(wrongPw.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrongPw.body.error.message).toBe(unknown.body.error.message);
    expect(wrongPw.headers['set-cookie']).toBeUndefined();
  });
});

describe('GET /api/auth/me and protected routes', () => {
  it('returns 401 without a session', async () => {
    const res = await request(app).get('/api/auth/me');
    expect(res.status).toBe(401);
  });

  it('returns the current user with a valid session', async () => {
    const { cookie, user } = await signupUser('me');
    const res = await request(app).get('/api/auth/me').set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(res.body.user.id).toBe(user.id);
  });

  it('rejects a tampered token', async () => {
    const { cookie } = await signupUser('tamper');
    const tampered = cookie.slice(0, -3) + (cookie.endsWith('abc') ? 'xyz' : 'abc');
    const res = await request(app).get('/api/auth/me').set('Cookie', tampered);
    expect(res.status).toBe(401);
  });

  it('rejects a token signed with a different secret (forged identity)', async () => {
    const victim = await signupUser('victim');
    const forged = jwt.sign({}, 'attacker-secret-attacker-secret-attacker', {
      subject: victim.user.id,
      issuer: 'askmydocs',
    });
    const res = await request(app).get('/api/auth/me').set('Cookie', `${AUTH_COOKIE}=${forged}`);
    expect(res.status).toBe(401);
  });

  it('rejects an unsigned "alg: none" token', async () => {
    const victim = await signupUser('none');
    const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    const body = Buffer.from(JSON.stringify({ sub: victim.user.id, iss: 'askmydocs' })).toString('base64url');
    const res = await request(app).get('/api/auth/me').set('Cookie', `${AUTH_COOKIE}=${header}.${body}.`);
    expect(res.status).toBe(401);
  });

  it('returns 401 if the account was deleted after the token was issued', async () => {
    const { cookie, user } = await signupUser('deleted');
    await db.delete(users).where(eq(users.id, user.id));
    const res = await request(app).get('/api/auth/me').set('Cookie', cookie);
    expect(res.status).toBe(401);
  });

  it('each session only ever sees its own user (isolation baseline)', async () => {
    const a = await signupUser('alice');
    const b = await signupUser('bob');
    const meA = await request(app).get('/api/auth/me').set('Cookie', a.cookie);
    const meB = await request(app).get('/api/auth/me').set('Cookie', b.cookie);
    expect(meA.body.user.id).toBe(a.user.id);
    expect(meB.body.user.id).toBe(b.user.id);
    // A user id in the body or query must be ignored.
    const spoof = await request(app).get(`/api/auth/me?userId=${b.user.id}`).set('Cookie', a.cookie);
    expect(spoof.body.user.id).toBe(a.user.id);
  });
});

describe('POST /api/auth/logout', () => {
  it('clears the session cookie', async () => {
    const res = await request(app).post('/api/auth/logout');
    expect(res.status).toBe(204);
    const cookie = (res.headers['set-cookie'] as unknown as string[]).join(';');
    expect(cookie).toMatch(new RegExp(`${AUTH_COOKIE}=;`));
    expect(cookie).toMatch(/Expires=Thu, 01 Jan 1970/);
  });
});
