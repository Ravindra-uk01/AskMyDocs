/**
 * Splits page text into overlapping chunks for embedding.
 *
 * Rules:
 *  - A chunk never spans two pages, so every chunk has exactly one page number to cite.
 *  - Lines are never split (a table row stays whole), unless one line alone is too long.
 *  - Consecutive chunks overlap by a few lines so a fact near a boundary is kept in context.
 *
 * Sizes are in characters (~4 characters per token for English):
 * 3200 chars ≈ 800 tokens, 480 chars ≈ 120 tokens.
 */

import { stripNul } from '../../utils/text';

export type PageText = { pageNumber: number; text: string };
export type TextChunk = { pageNumber: number; chunkIndex: number; content: string };

export type ChunkOptions = { maxChars?: number; overlapChars?: number };

export function chunkPages(pages: PageText[], opts: ChunkOptions = {}): TextChunk[] {
  const maxChars = opts.maxChars ?? 3200;
  const overlapChars = opts.overlapChars ?? 480;
  const chunks: TextChunk[] = [];

  for (const page of pages) {
    const lines = stripNul(page.text)
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .flatMap((l) => (l.length > maxChars ? splitLongLine(l, maxChars) : [l]));

    let current: string[] = [];
    let size = 0;
    let carried = 0; // how many lines at the start of `current` are overlap from the previous chunk

    const flush = () => {
      if (!current.length) return;
      chunks.push({ pageNumber: page.pageNumber, chunkIndex: chunks.length, content: current.join('\n') });
      // Start the next chunk with the last few lines of this one.
      const tail: string[] = [];
      let tailSize = 0;
      for (let i = current.length - 1; i > 0; i--) {
        if (tailSize + current[i].length + 1 > overlapChars) break;
        tail.unshift(current[i]);
        tailSize += current[i].length + 1;
      }
      current = tail;
      size = tailSize;
      carried = tail.length;
    };

    for (const line of lines) {
      if (size + line.length + 1 > maxChars && current.length) {
        if (current.length === carried) {
          // Only overlap so far: drop it rather than emit a duplicate chunk.
          current = [];
          size = 0;
          carried = 0;
        } else {
          flush();
          if (size + line.length + 1 > maxChars) {
            current = [];
            size = 0;
            carried = 0;
          }
        }
      }
      current.push(line);
      size += line.length + 1;
    }
    // Emit the rest unless it is only overlap already contained in the previous chunk.
    if (current.length > carried) flush();
  }
  return chunks;
}

function splitLongLine(line: string, maxChars: number): string[] {
  const parts: string[] = [];
  let current = '';
  for (const word of line.split(' ')) {
    if (current && current.length + word.length + 1 > maxChars) {
      parts.push(current);
      current = '';
    }
    // A single "word" longer than maxChars (e.g. a base64 blob) is cut hard.
    if (word.length > maxChars) {
      for (let i = 0; i < word.length; i += maxChars) parts.push(word.slice(i, i + maxChars));
      continue;
    }
    current = current ? `${current} ${word}` : word;
  }
  if (current) parts.push(current);
  return parts;
}

/** Text sent to the embedding model: the chunk plus where it came from. */
export const embeddingInput = (title: string, chunk: TextChunk) =>
  `${title} — page ${chunk.pageNumber}\n${chunk.content}`;
