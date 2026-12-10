import type { Request, Response } from 'express';
import { db } from '../db/client';
import { currentUserId } from '../middleware/auth';
import {
  deleteConversation,
  findConversation,
  listConversations,
  listMessages,
} from '../repositories/conversation.repository';
import { ask } from '../services/chat/chat.service';
import { notFound } from '../utils/errors';
import { askSchema } from '../validators/chat.validators';
import { parseId } from '../validators/document.validators';

const conversationId = (req: Request) => {
  try {
    return parseId(req.params.id);
  } catch {
    throw notFound('Conversation not found');
  }
};

export async function askQuestion(req: Request, res: Response) {
  const input = askSchema.parse(req.body);
  res.json(await ask(currentUserId(req), input));
}

export async function list(req: Request, res: Response) {
  res.json({ conversations: await listConversations(db, currentUserId(req)) });
}

export async function get(req: Request, res: Response) {
  const userId = currentUserId(req);
  const id = conversationId(req);
  const conversation = await findConversation(db, userId, id);
  if (!conversation) throw notFound('Conversation not found');
  const messages = await listMessages(db, userId, id);
  res.json({
    conversation: { id: conversation.id, title: conversation.title, createdAt: conversation.createdAt },
    messages,
  });
}

export async function remove(req: Request, res: Response) {
  const ok = await deleteConversation(db, currentUserId(req), conversationId(req));
  if (!ok) throw notFound('Conversation not found');
  res.status(204).end();
}
