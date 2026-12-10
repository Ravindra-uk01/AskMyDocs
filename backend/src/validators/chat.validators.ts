import { z } from 'zod';

export const askSchema = z.object({
  question: z.string().trim().min(1, 'Ask a question').max(2000, 'Questions can be at most 2000 characters'),
  conversationId: z.uuid().optional(),
  documentIds: z.array(z.uuid()).max(50).optional(),
});
