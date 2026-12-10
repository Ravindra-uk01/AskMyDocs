import { Router } from 'express';
import * as chat from '../controllers/chat.controller';
import { requireAuth } from '../middleware/auth';
import { chatLimiter } from '../middleware/rate-limit';

export const chatRouter = Router();
chatRouter.use(requireAuth);
chatRouter.post('/', chatLimiter, chat.askQuestion);

export const conversationRouter = Router();
conversationRouter.use(requireAuth);
conversationRouter.get('/', chat.list);
conversationRouter.get('/:id', chat.get);
conversationRouter.delete('/:id', chat.remove);
