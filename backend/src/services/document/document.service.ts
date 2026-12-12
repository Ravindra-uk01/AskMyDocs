import { createHash, randomUUID } from 'node:crypto';
import { and, eq, max, notInArray, sql } from 'drizzle-orm';
import { env } from '../../config/env';
import { db } from '../../db/client';
import { documentVersions, documents, storageCleanup } from '../../db/schema';
import {
  countActiveDocuments,
  findActiveDocument,
  findDocumentWithHash,
  listDocuments,
  listVersions,
  toSummary,
  type DocumentSummary,
} from '../../repositories/document.repository';
import { redactAnswersCiting } from '../../repositories/conversation.repository';
import { JOB_TYPES, cancelIngestJobs, enqueueJob } from '../../repositories/job.repository';
import { AppError, badRequest, conflict, notFound } from '../../utils/errors';
import { getStorage, storageKey } from '../storage/storage.service';

export const MAX_DOCUMENTS_PER_USER = env.MAX_DOCUMENTS_PER_USER;

export type UploadedFile = { originalname: string; mimetype: string; size: number; buffer: Buffer };
export type UploadResult = { documents: DocumentSummary[]; errors: { filename: string; message: string }[] };

/** Rejects anything that isn't really a PDF (checks the file's first bytes, not its name). */
function assertPdf(file: UploadedFile) {
  const header = file.buffer.subarray(0, 1024).toString('latin1');
  if (!header.includes('%PDF-')) {
    throw badRequest(`"${file.originalname}" is not a PDF. Only PDF files are supported.`);
  }
}

/** Multer decodes multipart filenames as latin1; browsers send UTF-8. Also strips any path. */
export function cleanTitle(originalname: string): string {
  const utf8 = Buffer.from(originalname, 'latin1').toString('utf8');
  const base = utf8.split(/[\\/]/).pop() ?? 'document.pdf';
  const cleaned = base.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 200);
  return cleaned || 'document.pdf';
}

const sha256 = (buf: Buffer) => createHash('sha256').update(buf).digest('hex');

export async function getDocuments(userId: string) {
  return listDocuments(db, userId);
}

export async function getDocument(userId: string, documentId: string) {
  const doc = await findActiveDocument(db, userId, documentId);
  if (!doc) throw notFound('Document not found');
  const versions = await listVersions(db, userId, documentId);
  return { ...toSummary(doc, versions), versions };
}

export async function uploadDocuments(userId: string, files: UploadedFile[]): Promise<UploadResult> {
  if (!files.length) throw badRequest('Choose at least one PDF to upload.');
  const result: UploadResult = { documents: [], errors: [] };
  let existing = await countActiveDocuments(db, userId);

  for (const file of files) {
    const title = cleanTitle(file.originalname);
    try {
      if (existing >= MAX_DOCUMENTS_PER_USER) {
        throw badRequest(`You can keep up to ${MAX_DOCUMENTS_PER_USER} documents. Delete some to upload more.`);
      }
      assertPdf(file);
      const fileHash = sha256(file.buffer);
      const duplicate = await findDocumentWithHash(db, userId, fileHash);
      if (duplicate) throw conflict(`This file is identical to "${duplicate.title}", which you already uploaded.`);

      const documentId = randomUUID();
      const versionId = randomUUID();
      const key = storageKey(userId, documentId, versionId);

      // File first: if the DB insert then fails we delete it; the reverse order could
      // leave a version row pointing at a file that doesn't exist.
      await getStorage().put(key, file.buffer, 'application/pdf');
      try {
        await db.transaction(async (tx) => {
          await tx.insert(documents).values({ id: documentId, userId, title, mimeType: 'application/pdf' });
          await tx.insert(documentVersions).values({
            id: versionId,
            documentId,
            userId,
            versionNo: 1,
            fileName: title,
            fileHash,
            storageKey: key,
            sizeBytes: file.size,
          });
          await enqueueJob(tx, JOB_TYPES.INGEST_VERSION, { versionId });
        });
      } catch (err) {
        await getStorage().delete(key).catch(() => {});
        throw err;
      }
      existing++;
      result.documents.push(await getDocument(userId, documentId));
    } catch (err) {
      if (!(err instanceof AppError)) throw err;
      result.errors.push({ filename: title, message: err.message });
    }
  }
  return result;
}

export async function addVersion(userId: string, documentId: string, file: UploadedFile | undefined) {
  if (!file) throw badRequest('Choose a PDF to upload as the new version.');
  const doc = await findActiveDocument(db, userId, documentId);
  if (!doc) throw notFound('Document not found');
  assertPdf(file);
  const fileHash = sha256(file.buffer);
  const fileName = cleanTitle(file.originalname);

  // Same bytes as the current version, or as a version still being processed?
  const [same] = await db
    .select({ versionNo: documentVersions.versionNo })
    .from(documentVersions)
    .where(
      and(
        eq(documentVersions.documentId, documentId),
        eq(documentVersions.fileHash, fileHash),
        notInArray(documentVersions.status, ['FAILED', 'SUPERSEDED']),
      ),
    )
    .limit(1);
  if (same) throw conflict(`This file is identical to version ${same.versionNo}. Nothing to update.`);

  const versionId = randomUUID();
  const key = storageKey(userId, documentId, versionId);
  await getStorage().put(key, file.buffer, 'application/pdf');
  try {
    await db.transaction(async (tx) => {
      // Lock the document so two uploads can't take the same version number.
      const locked = await tx.execute<{ status: string }>(
        sql`SELECT status FROM ${documents} WHERE id = ${documentId} AND user_id = ${userId} FOR UPDATE`,
      );
      if (locked.rows[0]?.status !== 'ACTIVE') throw notFound('Document not found');
      const [{ latest }] = await tx
        .select({ latest: max(documentVersions.versionNo) })
        .from(documentVersions)
        .where(eq(documentVersions.documentId, documentId));
      await tx.insert(documentVersions).values({
        id: versionId,
        documentId,
        userId,
        versionNo: (latest ?? 0) + 1,
        fileName,
        fileHash,
        storageKey: key,
        sizeBytes: file.size,
      });
      await tx.update(documents).set({ updatedAt: new Date() }).where(eq(documents.id, documentId));
      await enqueueJob(tx, JOB_TYPES.INGEST_VERSION, { versionId });
    });
  } catch (err) {
    await getStorage().delete(key).catch(() => {});
    throw err;
  }
  return getDocument(userId, documentId);
}

/** The original PDF of the current version (or of a specific version whose file still exists). */
export async function getDocumentFile(userId: string, documentId: string, versionId?: string) {
  const doc = await findActiveDocument(db, userId, documentId);
  if (!doc) throw notFound('Document not found');
  const versions = await listVersions(db, userId, documentId);
  const withFile = versions.filter((v) => v.status !== 'SUPERSEDED'); // superseded files are deleted
  const version = versionId
    ? withFile.find((v) => v.id === versionId)
    : (withFile.find((v) => v.id === doc.currentVersionId) ?? withFile[0]);
  if (!version) throw notFound('File not found');

  const [row] = await db
    .select({ storageKey: documentVersions.storageKey })
    .from(documentVersions)
    .where(and(eq(documentVersions.id, version.id), eq(documentVersions.userId, userId)));
  if (!row) throw notFound('File not found');
  const data = await getStorage().get(row.storageKey);
  return { title: version.fileName ?? doc.title, data };
}

/**
 * Deletes a document and everything derived from it: versions, chunks (cascade),
 * pending jobs, stored files, and chat answers that cited it (redacted). The file deletions are recorded in the same transaction,
 * so even if the process dies right after, the cleanup loop still removes them.
 */
export async function deleteDocument(userId: string, documentId: string) {
  const keys = await db.transaction(async (tx) => {
    const locked = await tx.execute<{ id: string }>(
      sql`SELECT id FROM ${documents} WHERE id = ${documentId} AND user_id = ${userId} FOR UPDATE`,
    );
    if (!locked.rows.length) throw notFound('Document not found');

    const versions = await tx
      .select({ id: documentVersions.id, storageKey: documentVersions.storageKey })
      .from(documentVersions)
      .where(eq(documentVersions.documentId, documentId));

    await cancelIngestJobs(
      tx,
      versions.map((v) => v.id),
    );
    if (versions.length) {
      await tx.insert(storageCleanup).values(versions.map((v) => ({ storageKey: v.storageKey })));
    }
    // Answers derived from this document go too (chat history policy: redact, keep the question).
    await redactAnswersCiting(tx, userId, documentId);
    // Cascades to document_versions and chunks.
    await tx.delete(documents).where(and(eq(documents.id, documentId), eq(documents.userId, userId)));
    return versions.map((v) => v.storageKey);
  });

  // Best effort now; anything that fails stays in storage_cleanup and is retried by the worker.
  for (const key of keys) {
    try {
      await getStorage().delete(key);
      await db.delete(storageCleanup).where(eq(storageCleanup.storageKey, key));
    } catch {
      /* retried later */
    }
  }
}

export const uploadLimits = () => ({
  fileSize: env.MAX_UPLOAD_MB * 1024 * 1024,
  files: env.MAX_FILES_PER_UPLOAD,
});
