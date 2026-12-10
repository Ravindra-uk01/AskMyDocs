/**
 * A problem with the document itself (corrupt, encrypted, too long, no text).
 * Retrying won't help, so the version is marked FAILED straight away and the
 * message is shown to the user. Anything else (network, API errors) is retried.
 */
export class IngestionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'IngestionError';
  }
}
