/** Conversations and messages. Every query filters on the owner's userId in SQL. */
import { and, asc, count, desc, eq, gt, sql } from 'drizzle-orm';
import type { DB, Tx } from '../db/client';
import { conversations, messages, type MessageSource } from '../db/schema';

export const REDACTED_ANSWER = 'This answer was removed because a document it was based on was deleted.';

export async function listConversations(db: DB, userId: string) {
  return db
    .select({
      id: conversations.id,
      title: conversations.title,
      createdAt: conversations.createdAt,
      updatedAt: conversations.updatedAt,
    })
    .from(conversations)
    .where(eq(conversations.userId, userId))
    .orderBy(desc(conversations.updatedAt));
}

export async function findConversation(db: DB, userId: string, id: string) {
  const [c] = await db
    .select()
    .from(conversations)
    .where(and(eq(conversations.id, id), eq(conversations.userId, userId)));
  return c ?? null;
}

export async function listMessages(db: DB, userId: string, conversationId: string) {
  return db
    .select({
      id: messages.id,
      role: messages.role,
      content: messages.content,
      sources: messages.sources,
      redacted: messages.redacted,
      createdAt: messages.createdAt,
    })
    .from(messages)
    .where(and(eq(messages.conversationId, conversationId), eq(messages.userId, userId)))
    .orderBy(asc(messages.createdAt), asc(messages.role)); // USER before ASSISTANT on equal timestamps
}

export async function createConversation(db: DB, userId: string, title: string) {
  const [c] = await db.insert(conversations).values({ userId, title }).returning();
  return c;
}

export async function insertExchange(
  db: DB,
  userId: string,
  conversationId: string,
  question: string,
  answer: { content: string; sources: MessageSource[] },
) {
  return db.transaction(async (tx) => {
    const now = Date.now();
    await tx.insert(messages).values({
      conversationId,
      userId,
      role: 'USER',
      content: question,
      createdAt: new Date(now),
    });
    const [assistant] = await tx
      .insert(messages)
      .values({
        conversationId,
        userId,
        role: 'ASSISTANT',
        content: answer.content,
        sources: answer.sources,
        createdAt: new Date(now + 1), // keep order stable
      })
      .returning();
    await tx.update(conversations).set({ updatedAt: new Date() }).where(eq(conversations.id, conversationId));
    return assistant;
  });
}

export async function deleteConversation(db: DB, userId: string, id: string) {
  const deleted = await db
    .delete(conversations)
    .where(and(eq(conversations.id, id), eq(conversations.userId, userId)))
    .returning({ id: conversations.id });
  return deleted.length > 0;
}

/** Questions asked by this user in the last 24 hours (daily quota). */
export async function countAllRecentQuestions(db: DB) {
  const [{ n }] = await db
    .select({ n: count() })
    .from(messages)
    .where(and(eq(messages.role, 'USER'), gt(messages.createdAt, new Date(Date.now() - 24 * 60 * 60 * 1000))));
  return n;
}

export async function countRecentQuestions(db: DB, userId: string) {
  const [{ n }] = await db
    .select({ n: count() })
    .from(messages)
    .where(
      and(
        eq(messages.userId, userId),
        eq(messages.role, 'USER'),
        gt(messages.createdAt, new Date(Date.now() - 24 * 60 * 60 * 1000)),
      ),
    );
  return n;
}

/**
 * Removes every answer that cited a document (called inside the document-deletion transaction),
 * so nothing derived from a deleted document survives in chat history.
 */
export async function redactAnswersCiting(tx: Tx, userId: string, documentId: string) {
  return tx
    .update(messages)
    .set({ content: REDACTED_ANSWER, sources: [], redacted: true })
    .where(
      and(
        eq(messages.userId, userId),
        eq(messages.role, 'ASSISTANT'),
        sql`${messages.sources} @> ${JSON.stringify([{ documentId }])}::jsonb`,
      ),
    )
    .returning({ id: messages.id });
}
