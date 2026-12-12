import type { RequestHandler } from 'express';
import { badRequest } from '../utils/errors';

/**
 * Postgres cannot store the NUL character (\u0000) in text, so a JSON string containing it would
 * fail later with a database error. Reject it up front, anywhere in the body, as a 400.
 */
function hasNul(value: unknown, depth = 0): boolean {
  if (typeof value === 'string') return value.includes('\u0000');
  if (depth > 20 || value === null || typeof value !== 'object') return false;
  for (const [k, v] of Object.entries(value)) {
    if (k.includes('\u0000') || hasNul(v, depth + 1)) return true;
  }
  return false;
}

export const rejectNulBytes: RequestHandler = (req, _res, next) => {
  if (hasNul(req.body)) return next(badRequest('Text contains an invalid character (NUL).'));
  next();
};
