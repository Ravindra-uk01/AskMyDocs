/**
 * Document + version data access. Every function takes the owner's userId and filters on it in SQL.
 */
import { and, count, desc, eq, inArray, notInArray } from 'drizzle-orm';
import type { DB } from '../db/client';
import { documentVersions, documents, type DocumentVersion } from '../db/schema';

export type VersionSummary = Pick<
  DocumentVersion,
  'id' | 'versionNo' | 'fileName' | 'status' | 'error' | 'pageCount' | 'sizeBytes' | 'createdAt' | 'processedAt'
>;

export type DocumentSummary = {
  id: string;
  title: string;
  createdAt: Date;
  updatedAt: Date;
  /** The version answers come from. Null until the first version is ready. */
  currentVersion: VersionSummary | null;
  /** The newest upload, which may still be processing or may have failed. */
  latestVersion: VersionSummary;
};

const versionColumns = {
  id: documentVersions.id,
  documentId: documentVersions.documentId,
  versionNo: documentVersions.versionNo,
  fileName: documentVersions.fileName,
  status: documentVersions.status,
  error: documentVersions.error,
  pageCount: documentVersions.pageCount,
  sizeBytes: documentVersions.sizeBytes,
  createdAt: documentVersions.createdAt,
  processedAt: documentVersions.processedAt,
};

export async function findActiveDocument(db: DB, userId: string, documentId: string) {
  const [doc] = await db
    .select()
    .from(documents)
    .where(and(eq(documents.id, documentId), eq(documents.userId, userId), eq(documents.status, 'ACTIVE')));
  return doc ?? null;
}

export async function listVersions(db: DB, userId: string, documentId: string) {
  return db
    .select(versionColumns)
    .from(documentVersions)
    .where(and(eq(documentVersions.documentId, documentId), eq(documentVersions.userId, userId)))
    .orderBy(desc(documentVersions.versionNo));
}

export async function listDocuments(db: DB, userId: string): Promise<DocumentSummary[]> {
  const docs = await db
    .select()
    .from(documents)
    .where(and(eq(documents.userId, userId), eq(documents.status, 'ACTIVE')))
    .orderBy(desc(documents.updatedAt));
  if (!docs.length) return [];

  const versions = await db
    .select(versionColumns)
    .from(documentVersions)
    .where(
      and(
        eq(documentVersions.userId, userId),
        inArray(
          documentVersions.documentId,
          docs.map((d) => d.id),
        ),
      ),
    )
    .orderBy(desc(documentVersions.versionNo));

  return docs.map((d) => toSummary(d, versions.filter((v) => v.documentId === d.id)));
}

export function toSummary(
  doc: { id: string; title: string; createdAt: Date; updatedAt: Date; currentVersionId: string | null },
  versionsNewestFirst: (VersionSummary & { documentId?: string })[],
): DocumentSummary {
  const strip = ({ documentId: _d, ...v }: VersionSummary & { documentId?: string }) => v;
  const current = versionsNewestFirst.find((v) => v.id === doc.currentVersionId);
  return {
    id: doc.id,
    title: doc.title,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
    currentVersion: current ? strip(current) : null,
    latestVersion: strip(versionsNewestFirst[0]),
  };
}

export async function countActiveDocuments(db: DB, userId: string) {
  const [{ n }] = await db
    .select({ n: count() })
    .from(documents)
    .where(and(eq(documents.userId, userId), eq(documents.status, 'ACTIVE')));
  return n;
}

/** Another live document of this user with the exact same file (by hash), if any. */
export async function findDocumentWithHash(db: DB, userId: string, fileHash: string) {
  const [hit] = await db
    .select({ id: documents.id, title: documents.title })
    .from(documentVersions)
    .innerJoin(documents, eq(documents.id, documentVersions.documentId))
    .where(
      and(
        eq(documentVersions.userId, userId),
        eq(documentVersions.fileHash, fileHash),
        eq(documents.status, 'ACTIVE'),
        notInArray(documentVersions.status, ['FAILED', 'SUPERSEDED']),
      ),
    )
    .limit(1);
  return hit ?? null;
}
