import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { inArray, like, or } from 'drizzle-orm';
import request from 'supertest';
import { createApp } from '../src/app';
import { db } from '../src/db/client';
import { fileBlobs, users } from '../src/db/schema';
import { AUTH_COOKIE } from '../src/services/auth/token';

export const app = createApp();

export const TEST_EMAIL_DOMAIN = '@test.local';
export const uniqueEmail = (label = 'user') => `${label}-${randomUUID().slice(0, 8)}${TEST_EMAIL_DOMAIN}`;

/** Signs up a fresh user and returns their session cookie for authenticated requests. */
export async function signupUser(label = 'user', password = 'correct-horse-battery') {
  const email = uniqueEmail(label);
  const res = await request(app).post('/api/auth/signup').send({ name: label, email, password });
  if (res.status !== 201) throw new Error(`signup failed: ${res.status} ${JSON.stringify(res.body)}`);
  return { user: res.body.user as { id: string; email: string; name: string }, email, password, cookie: sessionCookie(res) };
}

/** Extracts "amd_session=<token>" from a response's Set-Cookie header. */
export function sessionCookie(res: request.Response): string {
  const raw = res.headers['set-cookie'] as unknown as string[] | undefined;
  const found = raw?.find((c) => c.startsWith(`${AUTH_COOKIE}=`));
  if (!found) throw new Error('no session cookie set');
  return found.split(';')[0];
}

/** Deletes test users (cascading to their data) and their stored files, so runs leave nothing behind. */
export async function deleteTestUsers() {
  const ids = (await db.select({ id: users.id }).from(users).where(like(users.email, `%${TEST_EMAIL_DOMAIN}`))).map(
    (u) => u.id,
  );
  if (!ids.length) return;
  await db.delete(fileBlobs).where(or(...ids.map((id) => like(fileBlobs.key, `${id}/%`))));
  for (const id of ids) await rm(path.resolve('./.test-storage', id), { recursive: true, force: true });
  await db.delete(users).where(inArray(users.id, ids));
}
