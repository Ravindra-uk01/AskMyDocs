/**
 * THE ONLY PLACE that reads chunks for retrieval.
 *
 * Every function here MUST:
 *   1. take `userId` from the authenticated session (never from the request body),
 *   2. filter on it in SQL,
 *   3. join on documents.current_version_id so outdated versions can never be returned,
 *   4. exclude documents that are being deleted.
 * Do not fetch chunks and filter them in application code.
 */
import { and, cosineDistance, desc, eq, inArray, sql } from 'drizzle-orm';
import type { DB, Tx } from '../db/client';
import { chunks, documents } from '../db/schema';

export type ChunkInsert = typeof chunks.$inferInsert;

export type SearchHit = {
  chunkId: string;
  documentId: string;
  versionId: string;
  documentTitle: string;
  pageNumber: number;
  content: string;
  score: number;
};

type SearchOptions = {
  userId: string;
  documentIds?: string[]; // optional "ask only these documents" filter
  limit?: number;
};

/**
 * all: every word must appear (precise; used to decide if a question is clearly covered).
 * any: at least one word must appear, ranked by how many match (recall; used for chat retrieval,
 *      since questions contain words like "mentioned" or "my" that the document doesn't).
 */
export type KeywordMatch = 'all' | 'any';

/** Ownership + current-version + not-being-deleted filter, shared by both searches. */
function retrievableFor(userId: string, documentIds?: string[]) {
  return and(
    eq(chunks.userId, userId),
    eq(documents.userId, userId),
    eq(documents.status, 'ACTIVE'),
    documentIds?.length ? inArray(chunks.documentId, documentIds) : undefined,
  );
}

const currentVersionJoin = and(
  eq(documents.id, chunks.documentId),
  eq(documents.currentVersionId, chunks.versionId),
);

const hitColumns = {
  chunkId: chunks.id,
  documentId: chunks.documentId,
  versionId: chunks.versionId,
  documentTitle: documents.title,
  pageNumber: chunks.pageNumber,
  content: chunks.content,
};

/** Semantic search. score = cosine similarity (1 = identical). */
export async function vectorSearch(
  db: DB,
  queryEmbedding: number[],
  { userId, documentIds, limit = 20 }: SearchOptions,
): Promise<SearchHit[]> {
  const distance = cosineDistance(chunks.embedding, queryEmbedding);
  return db
    .select({ ...hitColumns, score: sql<number>`1 - (${distance})`.mapWith(Number) })
    .from(chunks)
    .innerJoin(documents, currentVersionJoin)
    .where(retrievableFor(userId, documentIds))
    .orderBy(distance)
    .limit(limit);
}

/** Keyword search (Postgres full-text). Catches exact terms, numbers and codes in tables. */
export async function keywordSearch(
  db: DB,
  query: string,
  { userId, documentIds, limit = 20, match = 'all' }: SearchOptions & { match?: KeywordMatch },
): Promise<SearchHit[]> {
  const tsQuery =
    match === 'all'
      ? sql`websearch_to_tsquery('english', ${query})`
      : sql`replace(plainto_tsquery('english', ${query})::text, ' & ', ' | ')::tsquery`;
  const rank = sql<number>`ts_rank_cd(${chunks.tsv}, ${tsQuery})`.mapWith(Number);
  return db
    .select({ ...hitColumns, score: rank })
    .from(chunks)
    .innerJoin(documents, currentVersionJoin)
    .where(and(retrievableFor(userId, documentIds), sql`${chunks.tsv} @@ ${tsQuery}`))
    .orderBy(desc(rank))
    .limit(limit);
}

/** Bulk insert, used by the ingestion worker inside its transaction. */
export async function insertChunks(tx: Tx, rows: ChunkInsert[]) {
  const BATCH = 200;
  for (let i = 0; i < rows.length; i += BATCH) {
    await tx.insert(chunks).values(rows.slice(i, i + BATCH));
  }
}

/** Removes every chunk of a superseded version (called right after the version switch). */
export async function deleteChunksForVersion(tx: Tx, versionId: string) {
  await tx.delete(chunks).where(eq(chunks.versionId, versionId));
}
