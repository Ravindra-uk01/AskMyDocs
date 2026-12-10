import type { Request } from 'express';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import { env } from '../config/env';

const message = (text: string) => ({ error: { code: 'RATE_LIMITED', message: text } });
const skip = () => !env.RATE_LIMIT_ENABLED;

const clientIp = (req: Request) => ipKeyGenerator(req.ip ?? 'unknown');

/**
 * Login: keyed on email + IP. Even if every request reaches Express from the same proxy IP,
 * guessing one account's password is capped, and other users aren't locked out.
 */
export const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  skip,
  keyGenerator: (req) => {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    return `${clientIp(req)}|${email}`;
  },
  message: message('Too many login attempts. Try again in a few minutes.'),
});

/** Signup: per IP, to stop scripted account creation (each account can spend API credits). */
export const signupLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 20,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  skip,
  keyGenerator: clientIp,
  message: message('Too many sign-ups from this network. Try again later.'),
});

/** Uploads: per signed-in user (each upload costs embedding credits). Runs after requireAuth. */
export const uploadLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 60,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  skip,
  keyGenerator: (req) => `user:${req.user?.id ?? clientIp(req)}`,
  message: message('Too many uploads in the last hour. Try again later.'),
});

/** Chat: per user, to cap burst API spend (a daily quota is enforced in the chat service too). */
export const chatLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 20,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  skip,
  keyGenerator: (req) => `user:${req.user?.id ?? clientIp(req)}`,
  message: message('You are asking questions too quickly. Wait a minute and try again.'),
});
