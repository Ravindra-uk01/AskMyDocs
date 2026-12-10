import { PDFDocument, StandardFonts } from 'pdf-lib';

/**
 * Builds real PDFs in memory for tests, so we don't commit binary fixtures.
 * Each page is a list of lines; a line can be plain text or table cells placed in columns.
 */
export type PdfLine = string | { cells: string[] };
export type PdfPage = { lines: PdfLine[]; header?: string; footer?: string };

export async function makePdf(pages: PdfPage[]): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const size = 11;

  for (const p of pages) {
    const page = doc.addPage([612, 792]);
    if (p.header) page.drawText(p.header, { x: 50, y: 760, size: 9, font });
    if (p.footer) page.drawText(p.footer, { x: 50, y: 30, size: 9, font });

    let y = 720;
    for (const line of p.lines) {
      if (typeof line === 'string') {
        page.drawText(line, { x: 50, y, size, font });
      } else {
        line.cells.forEach((cell, i) => page.drawText(cell, { x: 50 + i * 150, y, size, font }));
      }
      y -= 18;
    }
  }
  return Buffer.from(await doc.save());
}

/** N pages, each with a running header/footer and some body text. */
export function simpleDoc(bodies: string[][], title = 'ACME Handbook'): Promise<Buffer> {
  return makePdf(
    bodies.map((lines, i) => ({
      header: `${title} - Confidential`,
      footer: `Page ${i + 1} of ${bodies.length}`,
      lines,
    })),
  );
}
