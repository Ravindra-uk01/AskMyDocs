import type { Request, Response } from 'express';
import { currentUserId } from '../middleware/auth';
import * as documents from '../services/document/document.service';
import { badRequest } from '../utils/errors';
import { fileQuerySchema, parseId } from '../validators/document.validators';

export async function list(req: Request, res: Response) {
  res.json({ documents: await documents.getDocuments(currentUserId(req)) });
}

export async function get(req: Request, res: Response) {
  res.json({ document: await documents.getDocument(currentUserId(req), parseId(req.params.id)) });
}

export async function upload(req: Request, res: Response) {
  const files = (req.files as Express.Multer.File[] | undefined) ?? [];
  const result = await documents.uploadDocuments(currentUserId(req), files);
  if (!result.documents.length) {
    // Nothing was accepted: report it as an error with the per-file reasons.
    const err = badRequest(result.errors[0]?.message ?? 'Upload failed');
    res.status(result.errors.every((e) => /identical/.test(e.message)) ? 409 : err.statusCode).json({
      error: { code: 'UPLOAD_REJECTED', message: err.message, files: result.errors },
    });
    return;
  }
  res.status(202).json(result); // 202: accepted, indexing continues in the background
}

export async function addVersion(req: Request, res: Response) {
  const doc = await documents.addVersion(currentUserId(req), parseId(req.params.id), req.file);
  res.status(202).json({ document: doc });
}

export async function file(req: Request, res: Response) {
  const { version } = fileQuerySchema.parse(req.query);
  const { title, data } = await documents.getDocumentFile(currentUserId(req), parseId(req.params.id), version);
  res.setHeader('Content-Type', 'application/pdf');
  // inline = open in the browser's PDF viewer. RFC 5987 encoding keeps non-ASCII names intact.
  res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(title)}`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.send(data);
}

export async function remove(req: Request, res: Response) {
  await documents.deleteDocument(currentUserId(req), parseId(req.params.id));
  res.status(204).end();
}
