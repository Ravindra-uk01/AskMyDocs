import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { env } from './config/env';
import { errorHandler, notFoundHandler } from './middleware/error';
import { rejectNulBytes } from './middleware/reject-nul';
import { authRouter } from './routes/auth.routes';
import { chatRouter, conversationRouter } from './routes/chat.routes';
import { documentRouter } from './routes/document.routes';
import { healthRouter } from './routes/health.routes';

export function createApp() {
  const app = express();

  // How many proxy hops to trust for req.ip / req.protocol (rate limits, secure cookies).
  app.set('trust proxy', env.TRUST_PROXY);
  app.use(helmet());
  app.use(
    cors({
      origin: env.CORS_ORIGIN.split(',').map((o) => o.trim()),
      credentials: true, // auth cookie is sent cross-origin
    }),
  );
  app.use(express.json({ limit: '1mb' }));
  app.use(rejectNulBytes);
  app.use(cookieParser());

  app.use('/api/health', healthRouter);
  app.use('/api/auth', authRouter);
  app.use('/api/documents', documentRouter);
  app.use('/api/chat', chatRouter);
  app.use('/api/conversations', conversationRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
