import { count, eq, gt } from 'drizzle-orm';
import type { DB } from '../db/client';
import { users } from '../db/schema';

/** Public shape of a user. Never return password_hash from the API. */
export const publicUserColumns = {
  id: users.id,
  name: users.name,
  email: users.email,
  createdAt: users.createdAt,
};

export type PublicUser = { id: string; name: string; email: string; createdAt: Date };

export async function findUserByEmail(db: DB, email: string) {
  const [user] = await db.select().from(users).where(eq(users.email, email)).limit(1);
  return user ?? null;
}

export async function findPublicUserById(db: DB, id: string): Promise<PublicUser | null> {
  const [user] = await db.select(publicUserColumns).from(users).where(eq(users.id, id)).limit(1);
  return user ?? null;
}

export async function countRecentSignups(db: DB): Promise<number> {
  const [{ n }] = await db
    .select({ n: count() })
    .from(users)
    .where(gt(users.createdAt, new Date(Date.now() - 24 * 60 * 60 * 1000)));
  return n;
}

export async function createUser(
  db: DB,
  data: { name: string; email: string; passwordHash: string },
): Promise<PublicUser> {
  const [user] = await db.insert(users).values(data).returning(publicUserColumns);
  return user;
}
