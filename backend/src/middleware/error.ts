import type { ErrorRequestHandler, RequestHandler } from 'express';
import { MulterError } from 'multer';
import { ZodError } from 'zod';
import { env } from '../config/env';
import { isProd } from '../config/env';
import { LlmUnavailableError } from '../services/llm/llm.service';
import { EmbeddingUnavailableError } from '../services/embedding/embedding.service';
import { AppError } from '../utils/errors';

export const notFoundHandler: RequestHandler = (_req, res) => {
  res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Route not found' } });
};

export const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  if (err instanceof ZodError) {
    res.status(400).json({
      error: { code: 'VALIDATION_ERROR', message: 'Invalid request', details: err.issues },
    });
    return;
  }
  if (err instanceof MulterError) {
    const messages: Partial<Record<MulterError['code'], [number, string]>> = {
      LIMIT_FILE_SIZE: [413, `Each file must be ${env.MAX_UPLOAD_MB} MB or smaller.`],
      LIMIT_FILE_COUNT: [400, `Upload at most ${env.MAX_FILES_PER_UPLOAD} files at a time.`],
      LIMIT_UNEXPECTED_FILE: [400, 'Unexpected file field. Use "files" for uploads and "file" for a new version.'],
    };
    const [status, message] = messages[err.code] ?? [400, err.message];
    res.status(status).json({ error: { code: err.code, message } });
    return;
  }
  if (err instanceof LlmUnavailableError || err instanceof EmbeddingUnavailableError) {
    // Provider outage or missing key: tell the user plainly; nothing was stored.
    res.status(503).json({ error: { code: 'AI_UNAVAILABLE', message: err.message } });
    return;
  }
  if (err instanceof AppError) {
    res.status(err.statusCode).json({ error: { code: err.code, message: err.message } });
    return;
  }
  console.error(err);
  // Never leak internals (SQL, stack traces, document text) to the client in production.
  res.status(500).json({
    error: { code: 'INTERNAL', message: isProd ? 'Something went wrong' : String(err?.message ?? err) },
  });
};
