import type { Request, RequestHandler } from 'express';
import { AUTH_COOKIE, verifyToken } from '../services/auth/token';
import { unauthorized } from '../utils/errors';

/** Rejects the request with 401 unless it carries a valid session cookie. */
export const requireAuth: RequestHandler = (req, _res, next) => {
  const userId = verifyToken(req.cookies?.[AUTH_COOKIE]);
  if (!userId) throw unauthorized();
  req.user = { id: userId };
  next();
};

/** The authenticated user's id. Use this in controllers — never read a user id from the request body. */
export function currentUserId(req: Request): string {
  if (!req.user) throw unauthorized();
  return req.user.id;
}
