import type { CookieOptions } from 'express';
import jwt, { type SignOptions } from 'jsonwebtoken';
import { cookieSecure, env } from '../../config/env';

export const AUTH_COOKIE = 'amd_session';
const ISSUER = 'askmydocs';

type TokenPayload = { sub: string };

export function signToken(userId: string): string {
  return jwt.sign({}, env.JWT_SECRET, {
    subject: userId,
    issuer: ISSUER,
    algorithm: 'HS256',
    expiresIn: env.JWT_EXPIRES_IN as SignOptions['expiresIn'],
  });
}

/** Returns the user id, or null if the token is missing, invalid, expired or tampered with. */
export function verifyToken(token: string | undefined): string | null {
  if (!token) return null;
  try {
    const payload = jwt.verify(token, env.JWT_SECRET, {
      issuer: ISSUER,
      algorithms: ['HS256'], // never accept 'none' or other algorithms
    }) as TokenPayload;
    return typeof payload.sub === 'string' ? payload.sub : null;
  } catch {
    return null;
  }
}

/**
 * The frontend proxies /api/* through Next.js, so the cookie is first-party
 * and SameSite=Lax works (no third-party cookie problems in Safari).
 */
export function authCookieOptions(): CookieOptions {
  return {
    httpOnly: true, // not readable from JavaScript
    secure: cookieSecure,
    sameSite: 'lax',
    path: '/',
    maxAge: 7 * 24 * 60 * 60 * 1000,
  };
}
