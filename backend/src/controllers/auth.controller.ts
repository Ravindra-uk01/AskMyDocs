import type { Request, Response } from 'express';
import { currentUserId } from '../middleware/auth';
import * as authService from '../services/auth/auth.service';
import { AUTH_COOKIE, authCookieOptions } from '../services/auth/token';
import { loginSchema, signupSchema } from '../validators/auth.validators';

export async function signup(req: Request, res: Response) {
  const input = signupSchema.parse(req.body);
  const { user, token } = await authService.signup(input);
  res.cookie(AUTH_COOKIE, token, authCookieOptions());
  res.status(201).json({ user });
}

export async function login(req: Request, res: Response) {
  const input = loginSchema.parse(req.body);
  const { user, token } = await authService.login(input);
  res.cookie(AUTH_COOKIE, token, authCookieOptions());
  res.json({ user });
}

export function logout(_req: Request, res: Response) {
  const { maxAge: _ignored, ...options } = authCookieOptions();
  res.clearCookie(AUTH_COOKIE, options);
  res.status(204).end();
}

export async function me(req: Request, res: Response) {
  const user = await authService.getCurrentUser(currentUserId(req));
  res.json({ user });
}
