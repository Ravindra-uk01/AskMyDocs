import type { ErrorRequestHandler, RequestHandler } from 'express';
import { MulterError } from 'multer';
import { ZodError } from 'zod';
import { env } from '../config/env';
import { isProd } from '../config/env';
import { LlmUnavailableError } from '../services/llm/llm.service';
import { EmbeddingUnavailableError } from '../services/embedding/embedding.service';
import { AppError } from '../utils/errors';
import { safeErrorMessage } from '../utils/text';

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
  // body-parser (express.json): malformed JSON, too large, wrong charset/encoding...
  const type = (err as { type?: string })?.type;
  if (type === 'entity.parse.failed') {
    res.status(400).json({ error: { code: 'INVALID_JSON', message: 'The request body is not valid JSON.' } });
    return;
  }
  if (type === 'entity.too.large') {
    res.status(413).json({ error: { code: 'PAYLOAD_TOO_LARGE', message: 'The request body is too large.' } });
    return;
  }
  const status = (err as { status?: number })?.status;
  if (typeof status === 'number' && status >= 400 && status < 500 && (err as { expose?: boolean }).expose) {
    res.status(status).json({ error: { code: 'BAD_REQUEST', message: 'The request could not be processed.' } });
    return;
  }
  // Postgres rejected the data itself (e.g. 22021 invalid byte sequence, 22P05 untranslatable character).
  const pgCode = (err as { cause?: { code?: string }; code?: string })?.cause?.code ?? (err as { code?: string })?.code;
  if (typeof pgCode === 'string' && (pgCode === '22021' || pgCode === '22P05' || pgCode === '22P02')) {
    res.status(400).json({ error: { code: 'BAD_REQUEST', message: 'The request contains characters that cannot be stored.' } });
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
  // Log a clean summary only: database driver errors embed the SQL and its parameters (document text, emails).
  console.error('[error]', _req.method, _req.path, safeErrorMessage(err, 500));
  // Never leak internals (SQL, stack traces, document text) to the client in production.
  res.status(500).json({
    error: { code: 'INTERNAL', message: isProd ? 'Something went wrong' : String(err?.message ?? err) },
  });
};
