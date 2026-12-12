import { extractTextItems, getDocumentProxy } from 'unpdf';
import { stripNul } from '../../utils/text';
import { IngestionError } from './errors';
import { itemsToLines, looksScanned, removeRepeatedEdges } from './layout';

export type ExtractedPage = {
  pageNumber: number; // 1-based, as shown in PDF viewers
  text: string; // lines joined with \n
  scanned: boolean;
};

export type ExtractedPdf = { pageCount: number; pages: ExtractedPage[] };

export async function extractPdf(file: Buffer, maxPages: number): Promise<ExtractedPdf> {
  let pdf;
  try {
    // pdf.js may detach the buffer it is given, so pass a copy.
    pdf = await getDocumentProxy(new Uint8Array(file));
  } catch (err) {
    const name = (err as { name?: string })?.name;
    if (name === 'PasswordException') throw new IngestionError('This PDF is password-protected.');
    throw new IngestionError('This file could not be read as a PDF. It may be damaged.');
  }

  try {
    if (pdf.numPages === 0) throw new IngestionError('This PDF has no pages.');
    if (pdf.numPages > maxPages) {
      throw new IngestionError(`This PDF has ${pdf.numPages} pages. The limit is ${maxPages}.`);
    }

    const { items } = await extractTextItems(pdf);
    const linesPerPage = removeRepeatedEdges(items.map((pageItems) => itemsToLines(pageItems)));

    const pages = linesPerPage.map((lines, i) => {
      const text = stripNul(lines.join('\n'));
      return { pageNumber: i + 1, text, scanned: looksScanned(text) };
    });
    return { pageCount: pdf.numPages, pages };
  } catch (err) {
    if (err instanceof IngestionError) throw err;
    throw new IngestionError('Text could not be extracted from this PDF.');
  } finally {
    await pdf.loadingTask.destroy().catch(() => {}); // frees pdf.js memory
  }
}
