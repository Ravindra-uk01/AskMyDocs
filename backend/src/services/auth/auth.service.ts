import { env } from '../../config/env';
import { db } from '../../db/client';
import {
  countRecentSignups,
  createUser,
  findPublicUserById,
  findUserByEmail,
  type PublicUser,
} from '../../repositories/user.repository';
import { AppError, conflict, unauthorized } from '../../utils/errors';
import type { LoginInput, SignupInput } from '../../validators/auth.validators';
import { DUMMY_HASH, hashPassword, verifyPassword } from './password';
import { signToken } from './token';

type AuthResult = { user: PublicUser; token: string };

const PG_UNIQUE_VIOLATION = '23505';

export async function signup(input: SignupInput): Promise<AuthResult> {
  // Whole-site daily cap: limits how many accounts (each with its own quotas) anyone can create,
  // even if per-IP limits are dodged.
  if ((await countRecentSignups(db)) >= env.GLOBAL_SIGNUPS_PER_DAY) {
    throw new AppError(503, 'Sign-ups are temporarily paused. Please try again tomorrow.', 'SIGNUPS_PAUSED');
  }
  const passwordHash = await hashPassword(input.password);
  try {
    const user = await createUser(db, { name: input.name, email: input.email, passwordHash });
    return { user, token: signToken(user.id) };
  } catch (err) {
    // Unique index on email: also covers two signups racing each other.
    const code = (err as { code?: string; cause?: { code?: string } }).cause?.code ?? (err as { code?: string }).code;
    if (code === PG_UNIQUE_VIOLATION) throw conflict('An account with this email already exists');
    throw err;
  }
}

export async function login(input: LoginInput): Promise<AuthResult> {
  const user = await findUserByEmail(db, input.email);
  // Always run bcrypt so timing doesn't reveal whether the email exists.
  const ok = await verifyPassword(input.password, user?.passwordHash ?? DUMMY_HASH);
  if (!user || !ok) throw unauthorized('Invalid email or password');
  const { passwordHash: _omit, ...publicUser } = user;
  return { user: publicUser, token: signToken(user.id) };
}

export async function getCurrentUser(userId: string): Promise<PublicUser> {
  const user = await findPublicUserById(db, userId);
  if (!user) throw unauthorized(); // token valid but account no longer exists
  return user;
}
