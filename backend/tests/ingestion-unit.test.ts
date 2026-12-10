import { describe, expect, it } from 'vitest';
import { chunkPages } from '../src/services/ingestion/chunker';
import { IngestionError } from '../src/services/ingestion/errors';
import { CELL_SEPARATOR, itemsToLines, removeRepeatedEdges } from '../src/services/ingestion/layout';
import { extractPdf } from '../src/services/ingestion/pdf-extractor';
import { fakeVector } from '../src/services/embedding/embedding.service';
import { makePdf, simpleDoc } from './fixtures/pdf';

describe('layout: rebuilding lines from positioned text', () => {
  it('orders lines top to bottom and joins fragments left to right', () => {
    const lines = itemsToLines([
      { str: 'world', x: 80, y: 700, width: 30, fontSize: 10 },
      { str: 'Second line', x: 50, y: 680, width: 60, fontSize: 10 },
      { str: 'Hello', x: 50, y: 700, width: 25, fontSize: 10 },
    ]);
    expect(lines).toEqual(['Hello world', 'Second line']);
  });

  it('marks wide gaps as table cells', () => {
    const lines = itemsToLines([
      { str: 'Plan', x: 50, y: 700, width: 20, fontSize: 10 },
      { str: 'Price', x: 200, y: 700, width: 25, fontSize: 10 },
      { str: 'Basic', x: 50, y: 680, width: 25, fontSize: 10 },
      { str: '$10', x: 200, y: 680, width: 18, fontSize: 10 },
    ]);
    expect(lines).toEqual([`Plan${CELL_SEPARATOR}Price`, `Basic${CELL_SEPARATOR}$10`]);
  });

  it('removes running headers and footers but keeps body text', () => {
    const pages = [1, 2, 3, 4].map((n) => ['ACME - Confidential', `Body text ${n}`, `Page ${n} of 4`]);
    expect(removeRepeatedEdges(pages)).toEqual([1, 2, 3, 4].map((n) => [`Body text ${n}`]));
  });

  it('keeps body lines that differ only in their numbers', () => {
    const pages = [500, 700, 900].map((n) => ['Report', `Total: ${n}`, 'Signed']);
    const out = removeRepeatedEdges(pages);
    expect(out.map((p) => p.find((l) => l.startsWith('Total')))).toEqual(['Total: 500', 'Total: 700', 'Total: 900']);
  });

  it('leaves short documents alone (too few pages to detect repetition)', () => {
    const pages = [['Title', 'Body'], ['Title', 'More']];
    expect(removeRepeatedEdges(pages)).toEqual(pages);
  });
});

describe('chunker', () => {
  const page = (pageNumber: number, lines: string[]) => ({ pageNumber, text: lines.join('\n') });

  it('never mixes pages and numbers chunks in order', () => {
    const chunks = chunkPages([page(1, ['a']), page(2, ['b']), page(3, ['c'])]);
    expect(chunks.map((c) => [c.pageNumber, c.chunkIndex, c.content])).toEqual([
      [1, 0, 'a'],
      [2, 1, 'b'],
      [3, 2, 'c'],
    ]);
  });

  it('splits long pages on line boundaries, with overlap, and never cuts a line', () => {
    const lines = Array.from({ length: 40 }, (_, i) => `Row ${i} | value ${'x'.repeat(30)}`);
    const chunks = chunkPages([page(7, lines)], { maxChars: 300, overlapChars: 100 });

    expect(chunks.length).toBeGreaterThan(3);
    for (const c of chunks) {
      expect(c.pageNumber).toBe(7);
      expect(c.content.length).toBeLessThanOrEqual(300);
      for (const l of c.content.split('\n')) expect(lines).toContain(l); // whole lines only
    }
    // Every line appears somewhere.
    const all = chunks.map((c) => c.content).join('\n');
    for (const l of lines) expect(all).toContain(l);
    // Each chunk starts with lines from the end of the previous one (overlap).
    for (let i = 1; i < chunks.length; i++) {
      const prev = chunks[i - 1].content.split('\n');
      expect(prev).toContain(chunks[i].content.split('\n')[0]);
    }
  });

  it('does not emit a chunk made only of overlap', () => {
    const lines = ['short one', 'short two', 'L'.repeat(290)];
    const chunks = chunkPages([page(1, lines)], { maxChars: 300, overlapChars: 50 });
    const contents = chunks.map((c) => c.content);
    expect(new Set(contents).size).toBe(contents.length); // no duplicates
    expect(contents.some((c) => c === 'short two')).toBe(false);
  });

  it('hard-splits a single line that is longer than a chunk', () => {
    const chunks = chunkPages([page(1, ['word '.repeat(200).trim()])], { maxChars: 300, overlapChars: 0 });
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) expect(c.content.length).toBeLessThanOrEqual(300);
  });

  it('skips empty pages', () => {
    expect(chunkPages([page(1, ['', '  ']), page(2, ['text'])]).map((c) => c.pageNumber)).toEqual([2]);
  });
});

describe('PDF extraction (real PDFs)', () => {
  it('extracts text per page with correct page numbers and strips headers/footers', async () => {
    const pdf = await simpleDoc([
      ['Refunds are processed within 14 days.'],
      ['Shipping is free above 500 rupees.'],
      ['Support is available on weekdays.'],
    ]);
    const out = await extractPdf(pdf, 300);

    expect(out.pageCount).toBe(3);
    expect(out.pages.map((p) => p.pageNumber)).toEqual([1, 2, 3]);
    expect(out.pages[1].text).toBe('Shipping is free above 500 rupees.');
    for (const p of out.pages) {
      expect(p.text).not.toContain('Confidential');
      expect(p.text).not.toMatch(/Page \d of 3/);
    }
  });

  it('keeps table rows together with their cells in column order', async () => {
    const pdf = await makePdf([
      {
        lines: [
          'Fee schedule',
          { cells: ['Plan', 'Monthly fee', 'Late fee'] },
          { cells: ['Basic', 'Rs 499', 'Rs 50'] },
          { cells: ['Premium', 'Rs 999', 'Rs 100'] },
        ],
      },
    ]);
    const [page] = (await extractPdf(pdf, 300)).pages;
    expect(page.text.split('\n')).toEqual([
      'Fee schedule',
      'Plan | Monthly fee | Late fee',
      'Basic | Rs 499 | Rs 50',
      'Premium | Rs 999 | Rs 100',
    ]);
  });

  it('flags pages without text as scanned, but not short pages', async () => {
    const pdf = await makePdf([{ lines: ['Real text on the first page here.'] }, { lines: [] }, { lines: ['Terms apply.'] }]);
    const out = await extractPdf(pdf, 300);
    expect(out.pages.map((p) => p.scanned)).toEqual([false, true, false]);
    expect(out.pages[2].text).toBe('Terms apply.');
  });

  it('rejects documents over the page limit', async () => {
    const pdf = await simpleDoc([['a'], ['b'], ['c']]);
    await expect(extractPdf(pdf, 2)).rejects.toThrow(new IngestionError('This PDF has 3 pages. The limit is 2.'));
  });

  it('rejects files that are not valid PDFs', async () => {
    await expect(extractPdf(Buffer.from('%PDF-1.7 this is not really a pdf'), 300)).rejects.toBeInstanceOf(
      IngestionError,
    );
  });
});

describe('fake embeddings (test helper)', () => {
  it('is deterministic, normalised and puts related text closer', () => {
    const cos = (a: number[], b: number[]) => a.reduce((s, x, i) => s + x * b[i], 0);
    const q = fakeVector('late fee for premium plan');
    const related = fakeVector('Premium plan late fee is Rs 100');
    const unrelated = fakeVector('Support is available on weekdays');
    expect(fakeVector('same text')).toEqual(fakeVector('same text'));
    expect(cos(q, related)).toBeGreaterThan(cos(q, unrelated));
  });
});
