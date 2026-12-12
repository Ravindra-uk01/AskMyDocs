/**
 * Postgres text columns cannot hold NUL (\u0000), and pdf.js can emit it for fonts with broken
 * Unicode maps. Strip it from anything that came from a document before it is stored or embedded.
 */
export const stripNul = (s: string) => s.replace(/\u0000/g, '');

/**
 * A short, single-purpose message that is safe to store and show: no NUL or control characters,
 * and never the SQL text / parameters that database driver errors embed (those contain document text).
 */
export function safeErrorMessage(err: unknown, max = 300): string {
  let message = err instanceof Error ? err.message : String(err);
  if (/^Failed query:/i.test(message)) {
    const cause = err instanceof Error ? (err as { cause?: unknown }).cause : undefined;
    message = cause instanceof Error ? `Database error: ${cause.message}` : 'Database error';
  }
  return message.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}
