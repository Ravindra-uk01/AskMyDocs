import bcrypt from 'bcryptjs';

const COST = 12;

export const hashPassword = (plain: string) => bcrypt.hash(plain, COST);
export const verifyPassword = (plain: string, hash: string) => bcrypt.compare(plain, hash);

/**
 * Used when the email doesn't exist, so a failed login takes about as long
 * either way and response timing doesn't reveal which emails are registered.
 */
export const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', COST);
