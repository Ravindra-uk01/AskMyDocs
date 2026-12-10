/**
 * Pure text-layout helpers (no PDF library here, so they are easy to unit test).
 *
 * PDF text comes out as positioned fragments, not lines. We rebuild lines from
 * their positions so that a table row stays on one line with its cells in order,
 * which keeps "header -> value" relationships intact for retrieval.
 */

export type TextItem = {
  str: string;
  x: number; // left edge (PDF units, origin bottom-left)
  y: number; // baseline
  width: number;
  fontSize: number;
};

/** Marker between table cells / columns that are far apart on the same line. */
export const CELL_SEPARATOR = ' | ';

/** Groups fragments into lines (top to bottom) and joins each line left to right. */
export function itemsToLines(items: TextItem[]): string[] {
  const usable = items.filter((i) => i.str.trim().length > 0);
  if (!usable.length) return [];

  // Top of the page first (PDF y grows upwards).
  const sorted = [...usable].sort((a, b) => b.y - a.y || a.x - b.x);

  const lines: TextItem[][] = [];
  for (const item of sorted) {
    const current = lines[lines.length - 1];
    const tolerance = Math.max(2, (item.fontSize || 10) * 0.5);
    if (current && Math.abs(current[0].y - item.y) <= tolerance) current.push(item);
    else lines.push([item]);
  }

  return lines
    .map((line) => joinLine(line.sort((a, b) => a.x - b.x)))
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

function joinLine(line: TextItem[]): string {
  let out = line[0].str;
  for (let i = 1; i < line.length; i++) {
    const prev = line[i - 1];
    const cur = line[i];
    const gap = cur.x - (prev.x + prev.width);
    const size = cur.fontSize || prev.fontSize || 10;
    if (gap > size * 1.5) out += CELL_SEPARATOR; // a wide gap = next column / table cell
    else if (gap > size * 0.1 && !out.endsWith(' ') && !cur.str.startsWith(' ')) out += ' ';
    out += cur.str;
  }
  return out;
}

/** "3", "Page 3", "page 3 of 10", "3/10", "- 3 -" */
const PAGE_NUMBER_LINE = /^[-–\s]*(page\s*)?\d+(\s*(of|\/)\s*\d+)?[-–\s]*$/i;

/**
 * Key used to compare edge lines across pages. Lines must match exactly, except page-number
 * lines, where the number itself may differ. (Normalising digits in every line would treat
 * body lines like "Total: 500" and "Total: 700" as a repeated footer and delete them.)
 */
function edgeKey(line: string): string {
  const l = line.toLowerCase().replace(/\s+/g, ' ').trim();
  return PAGE_NUMBER_LINE.test(l) ? `#page:${l.replace(/\d+/g, '#')}` : l;
}

/**
 * Removes running headers/footers (lines repeated at the top or bottom of most pages).
 * They add noise to every chunk and make unrelated pages look similar.
 */
export function removeRepeatedEdges(pages: string[][], edgeLines = 2, threshold = 0.6): string[][] {
  if (pages.length < 3) return pages;

  const counts = new Map<string, number>();
  for (const lines of pages) {
    const edges = new Set([...lines.slice(0, edgeLines), ...lines.slice(-edgeLines)].map(edgeKey));
    for (const e of edges) if (e) counts.set(e, (counts.get(e) ?? 0) + 1);
  }
  const repeated = new Set([...counts].filter(([, n]) => n / pages.length >= threshold).map(([l]) => l));
  if (!repeated.size) return pages;

  return pages.map((lines) =>
    lines.filter((line, i) => {
      const atEdge = i < edgeLines || i >= lines.length - edgeLines;
      return !(atEdge && repeated.has(edgeKey(line)));
    }),
  );
}

/**
 * A page with no extractable text is probably a scanned image (or blank).
 * Deliberately strict: short real pages ("Terms apply.", "Signature") must NOT be skipped.
 */
export const looksScanned = (text: string) => text.replace(/\s/g, '').length < 3;
