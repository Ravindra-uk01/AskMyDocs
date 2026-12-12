import { Router } from 'express';
import * as auth from '../controllers/auth.controller';
import { requireAuth } from '../middleware/auth';
import { loginEmailLimiter, loginLimiter, signupLimiter } from '../middleware/rate-limit';

export const authRouter = Router();

authRouter.post('/signup', signupLimiter, auth.signup);
authRouter.post('/login', loginEmailLimiter, loginLimiter, auth.login);
authRouter.post('/logout', auth.logout);
authRouter.get('/me', requireAuth, auth.me);
