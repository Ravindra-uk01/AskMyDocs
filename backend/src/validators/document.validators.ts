import { z } from 'zod';
import { notFound } from '../utils/errors';

const uuid = z.uuid();

/** An id that isn't a UUID can't exist: answer 404 instead of letting Postgres throw. */
export function parseId(value: unknown): string {
  const r = uuid.safeParse(value);
  if (!r.success) throw notFound('Document not found');
  return r.data;
}

export const fileQuerySchema = z.object({
  version: z.uuid().optional(),
});
