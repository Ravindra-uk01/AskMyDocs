/**
 * Hybrid retrieval: semantic (pgvector) + keyword (Postgres full-text), merged with
 * Reciprocal Rank Fusion. All filtering (owner, current version, not deleted) happens in SQL
 * inside chunk.repository.ts — this file only combines and scores results.
 */
import { env } from '../../config/env';
import { db } from '../../db/client';
import { keywordSearch, vectorSearch, type SearchHit } from '../../repositories/chunk.repository';
import { getEmbeddingProvider } from '../embedding/embedding.service';

export type RetrievedChunk = SearchHit & {
  /** Cosine similarity to the question (null if only found by keyword search). */
  similarity: number | null;
  rrf: number;
};

export type RetrievalResult = {
  chunks: RetrievedChunk[];
  /** False = nothing relevant enough; the caller refuses without calling the LLM. */
  relevant: boolean;
  bestSimilarity: number;
};

const CANDIDATES = 20;
const RRF_K = 60; // standard constant; dampens the advantage of rank 1 vs rank 2

/** Reciprocal Rank Fusion: score = Σ 1 / (k + rank) over the lists a chunk appears in. */
export function reciprocalRankFusion(lists: SearchHit[][], k = RRF_K): (SearchHit & { rrf: number })[] {
  const merged = new Map<string, SearchHit & { rrf: number }>();
  for (const list of lists) {
    list.forEach((hit, i) => {
      const existing = merged.get(hit.chunkId);
      const add = 1 / (k + i + 1);
      if (existing) existing.rrf += add;
      else merged.set(hit.chunkId, { ...hit, rrf: add });
    });
  }
  return [...merged.values()].sort((a, b) => b.rrf - a.rrf);
}

export async function retrieve(
  question: string,
  opts: { userId: string; documentIds?: string[]; topK?: number },
): Promise<RetrievalResult> {
  const topK = opts.topK ?? env.RETRIEVAL_TOP_K;
  const scope = { userId: opts.userId, documentIds: opts.documentIds, limit: CANDIDATES };

  const [queryVector] = await getEmbeddingProvider().embed([question]);
  const [semantic, keywordAny, keywordAll] = await Promise.all([
    vectorSearch(db, queryVector, scope),
    keywordSearch(db, question, { ...scope, match: 'any' }),
    keywordSearch(db, question, { ...scope, match: 'all', limit: 1 }),
  ]);

  const similarityById = new Map(semantic.map((h) => [h.chunkId, h.score]));
  const fused = reciprocalRankFusion([semantic, keywordAny])
    .slice(0, topK)
    .map((h) => ({ ...h, similarity: similarityById.get(h.chunkId) ?? null }));

  const bestSimilarity = semantic[0]?.score ?? 0;
  // Relevant if semantically close enough, OR some chunk contains every word of the question
  // (exact terms like a clause number or product code that embeddings can miss).
  const relevant = fused.length > 0 && (bestSimilarity >= env.RETRIEVAL_MIN_SIMILARITY || keywordAll.length > 0);

  return { chunks: fused, relevant, bestSimilarity };
}
