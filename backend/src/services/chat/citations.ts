/**
 * Turns the model's raw answer into a verified answer.
 *
 *  - Citations like [3], [1][2] or [1, 2] are parsed.
 *  - Any citation that doesn't point to a chunk we actually retrieved is removed.
 *  - Citations are renumbered 1..n in order of first use, so the UI shows [1], [2], …
 *  - An answer with no valid citation is not trusted: it becomes a refusal.
 */
import type { MessageSource } from '../../db/schema';
import type { RetrievedChunk } from '../retrieval/retrieval.service';
import { NOT_FOUND } from './prompt';

export const REFUSAL_NOT_FOUND = "I couldn't find this in your documents.";
export const REFUSAL_UNSUPPORTED =
  "I couldn't find a reliable answer with a source in your documents, so I won't guess.";

export type VerifiedAnswer = {
  content: string;
  sources: MessageSource[];
  refused: boolean;
  /** Citations the model made up (pointing at nothing we retrieved). For logging/eval. */
  droppedCitations: number[];
};

const CITATION_GROUP = /\[(\s*\d+\s*(?:[,;]\s*\d+\s*)*)\]/g;
const QUOTE_LENGTH = 280;

export function verifyAnswer(raw: string, chunks: RetrievedChunk[]): VerifiedAnswer {
  const text = raw.trim();
  if (!text || text === NOT_FOUND || text.startsWith(NOT_FOUND)) {
    return { content: REFUSAL_NOT_FOUND, sources: [], refused: true, droppedCitations: [] };
  }

  const order: number[] = []; // original indexes, in order of first valid use
  const dropped = new Set<number>();

  const rewritten = text.replace(CITATION_GROUP, (_m, inner: string) => {
    const kept = inner
      .split(/[,;]/)
      .map((n) => Number(n.trim()))
      .filter((n) => {
        const valid = Number.isInteger(n) && n >= 1 && n <= chunks.length;
        if (!valid) dropped.add(n);
        return valid;
      });
    for (const n of kept) if (!order.includes(n)) order.push(n);
    return [...new Set(kept)].map((n) => `[${order.indexOf(n) + 1}]`).join('');
  });

  if (!order.length) {
    return { content: REFUSAL_UNSUPPORTED, sources: [], refused: true, droppedCitations: [...dropped] };
  }

  const content = rewritten
    .replace(new RegExp(`\\b${NOT_FOUND}\\b`, 'g'), '') // a stray sentinel inside a partial answer
    .replace(/[ \t]+([.,;:])/g, '$1') // tidy spaces left where a citation was removed
    .replace(/[ \t]{2,}/g, ' ')
    .trim();

  const sources: MessageSource[] = order.map((original, i) => {
    const c = chunks[original - 1];
    return {
      n: i + 1,
      documentId: c.documentId,
      versionId: c.versionId,
      documentTitle: c.documentTitle,
      pageNumber: c.pageNumber,
      chunkId: c.chunkId,
      quote: c.content.length > QUOTE_LENGTH ? `${c.content.slice(0, QUOTE_LENGTH).trimEnd()}…` : c.content,
    };
  });

  return { content, sources, refused: false, droppedCitations: [...dropped] };
}
