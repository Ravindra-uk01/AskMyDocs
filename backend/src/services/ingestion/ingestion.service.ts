/**
 * Turns an uploaded version into searchable chunks, then makes it the document's current version.
 *
 * Guarantees (see CLAUDE.md, rule 3):
 *  - Chunks are inserted and current_version_id is switched in ONE transaction, so search sees
 *    either the old version or the new one, never a mix and never a half-indexed version.
 *  - If anything fails, the previous version stays current and searchable.
 *  - The old version's chunks are deleted in that same transaction; its file is queued for deletion.
 *  - An older version finishing after a newer one never replaces it.
 */
import { eq, sql } from 'drizzle-orm';
import { env } from '../../config/env';
import { db } from '../../db/client';
import { documentVersions, documents, storageCleanup } from '../../db/schema';
import { deleteChunksForVersion, insertChunks } from '../../repositories/chunk.repository';
import { getEmbeddingProvider } from '../embedding/embedding.service';
import { getStorage } from '../storage/storage.service';
import { chunkPages, embeddingInput } from './chunker';
import { IngestionError } from './errors';
import { extractPdf } from './pdf-extractor';

export type IngestOutcome = 'ready' | 'superseded' | 'skipped';

export async function ingestVersion(versionId: string): Promise<IngestOutcome> {
  const [row] = await db
    .select({ version: documentVersions, document: documents })
    .from(documentVersions)
    .innerJoin(documents, eq(documents.id, documentVersions.documentId))
    .where(eq(documentVersions.id, versionId));

  // Deleted, being deleted, or already handled (e.g. a retried job): nothing to do.
  if (!row || row.document.status !== 'ACTIVE') return 'skipped';
  if (row.version.status !== 'QUEUED' && row.version.status !== 'PROCESSING') return 'skipped';
  const { version, document } = row;

  await db
    .update(documentVersions)
    .set({ status: 'PROCESSING', error: null })
    .where(eq(documentVersions.id, versionId));

  // 1. Extract → chunk → embed. All slow work happens outside the transaction.
  const file = await getStorage().get(version.storageKey);
  const pdf = await extractPdf(file, env.MAX_PAGES);
  const readable = pdf.pages.filter((p) => !p.scanned);
  if (!readable.length) {
    throw new IngestionError(
      'No readable text found. This looks like a scanned PDF, and scanned documents (OCR) are not supported yet.',
    );
  }
  const chunks = chunkPages(readable);
  const vectors = await getEmbeddingProvider().embed(chunks.map((c) => embeddingInput(document.title, c)));
  const scannedPages = pdf.pages.filter((p) => p.scanned).map((p) => p.pageNumber);

  // 2. Commit atomically.
  return db.transaction(async (tx) => {
    // Lock the document row so concurrent finishes / deletes are serialised.
    const locked = await tx.execute<{ status: string; current_version_id: string | null }>(
      sql`SELECT status, current_version_id FROM ${documents} WHERE id = ${document.id} FOR UPDATE`,
    );
    const doc = locked.rows[0];
    if (!doc || doc.status !== 'ACTIVE') return 'skipped';

    // Is a NEWER version already current? Then this one is outdated on arrival.
    if (doc.current_version_id) {
      const [current] = await tx
        .select({ versionNo: documentVersions.versionNo })
        .from(documentVersions)
        .where(eq(documentVersions.id, doc.current_version_id));
      if (current && current.versionNo > version.versionNo) {
        await tx
          .update(documentVersions)
          .set({ status: 'SUPERSEDED', pageCount: pdf.pageCount, processedAt: new Date() })
          .where(eq(documentVersions.id, version.id));
        await tx.insert(storageCleanup).values({ storageKey: version.storageKey });
        return 'superseded';
      }
    }

    await insertChunks(
      tx,
      chunks.map((c, i) => ({
        userId: document.userId,
        documentId: document.id,
        versionId: version.id,
        pageNumber: c.pageNumber,
        chunkIndex: c.chunkIndex,
        content: c.content,
        embedding: vectors[i],
      })),
    );
    await tx
      .update(documentVersions)
      .set({
        status: 'READY',
        pageCount: pdf.pageCount,
        processedAt: new Date(),
        error: scannedPages.length
          ? `No text found on page${scannedPages.length > 1 ? 's' : ''} ${scannedPages.join(', ')} (scanned images can't be read yet).`
          : null,
      })
      .where(eq(documentVersions.id, version.id));
    await tx
      .update(documents)
      .set({ currentVersionId: version.id, title: version.fileName ?? document.title, updatedAt: new Date() })
      .where(eq(documents.id, document.id));

    // Retire the previous version: its chunks go now, its file is deleted by the cleanup loop.
    if (doc.current_version_id && doc.current_version_id !== version.id) {
      const [previous] = await tx
        .update(documentVersions)
        .set({ status: 'SUPERSEDED' })
        .where(eq(documentVersions.id, doc.current_version_id))
        .returning({ storageKey: documentVersions.storageKey });
      await deleteChunksForVersion(tx, doc.current_version_id);
      if (previous) await tx.insert(storageCleanup).values({ storageKey: previous.storageKey });
    }
    return 'ready';
  });
}

/** Records a permanent failure on the version (shown to the user). */
export async function markVersionFailed(versionId: string, message: string) {
  await db
    .update(documentVersions)
    .set({ status: 'FAILED', error: message, processedAt: new Date() })
    .where(eq(documentVersions.id, versionId));
}
