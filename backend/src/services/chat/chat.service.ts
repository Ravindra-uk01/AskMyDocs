/**
 * Answering a question:
 *   1. (follow-ups) rewrite into a standalone question using earlier QUESTIONS only
 *   2. hybrid retrieval, scoped in SQL to this user's current document versions
 *   3. nothing relevant → refuse WITHOUT calling the LLM
 *   4. LLM answers from numbered, delimited, untrusted document excerpts
 *   5. citations verified against what was actually retrieved; unsupported answers → refusal
 *   6. question + verified answer stored together
 */
import { db } from '../../db/client';
import {
  countAllRecentQuestions,
  countRecentQuestions,
  createConversation,
  findConversation,
  insertExchange,
  listMessages,
} from '../../repositories/conversation.repository';
import { env } from '../../config/env';
import { AppError, notFound } from '../../utils/errors';
import { getLlmProvider } from '../llm/llm.service';
import { retrieve } from '../retrieval/retrieval.service';
import { REFUSAL_NOT_FOUND, verifyAnswer } from './citations';
import { buildAnswerMessages, buildRewriteMessages } from './prompt';

export type AskInput = { question: string; conversationId?: string; documentIds?: string[] };

const HISTORY_QUESTIONS = 3;

export async function ask(userId: string, input: AskInput) {
  const question = input.question.trim();

  if ((await countRecentQuestions(db, userId)) >= env.CHAT_DAILY_QUESTION_LIMIT) {
    throw new AppError(429, `You've reached today's limit of ${env.CHAT_DAILY_QUESTION_LIMIT} questions.`, 'QUOTA');
  }

  // Whole-site daily cap: a hard ceiling on the API bill however many accounts exist.
  if ((await countAllRecentQuestions(db)) >= env.GLOBAL_DAILY_QUESTION_LIMIT) {
    throw new AppError(429, 'The service has reached its daily question limit. Please try again tomorrow.', 'GLOBAL_QUOTA');
  }

  // An existing conversation must belong to this user. A new one is only created once there's
  // an answer to store, so a failed request (e.g. provider outage) leaves no empty conversation.
  const existing = input.conversationId ? await findConversation(db, userId, input.conversationId) : null;
  if (input.conversationId && !existing) throw notFound('Conversation not found');

  // 1. Standalone question for retrieval.
  const earlier = existing
    ? (await listMessages(db, userId, existing.id))
        .filter((m) => m.role === 'USER')
        .slice(-HISTORY_QUESTIONS)
        .map((m) => m.content)
    : [];
  let searchQuestion = question;
  if (earlier.length) {
    const rewritten = await getLlmProvider().complete(buildRewriteMessages(earlier, question), { maxTokens: 120 });
    if (rewritten && rewritten.length < 1000) searchQuestion = rewritten.trim();
  }

  // 2–3. Retrieve; refuse early if nothing is relevant.
  const retrieval = await retrieve(searchQuestion, { userId, documentIds: input.documentIds });
  let answer;
  if (!retrieval.relevant) {
    answer = { content: REFUSAL_NOT_FOUND, sources: [], refused: true, droppedCitations: [] };
  } else {
    // 4–5. Answer and verify.
    const raw = await getLlmProvider().complete(buildAnswerMessages(searchQuestion, retrieval.chunks));
    answer = verifyAnswer(raw, retrieval.chunks);
    if (answer.droppedCitations.length && env.NODE_ENV !== 'test') {
      console.warn(`[chat] dropped invalid citations: ${answer.droppedCitations.join(', ')}`);
    }
  }

  // 6. Store.
  const conversation = existing ?? (await createConversation(db, userId, titleFrom(question)));
  const message = await insertExchange(db, userId, conversation.id, question, answer);
  return {
    conversationId: conversation.id,
    conversationTitle: conversation.title,
    message: {
      id: message.id,
      role: message.role,
      content: message.content,
      sources: message.sources,
      redacted: message.redacted,
      createdAt: message.createdAt,
      refused: answer.refused,
    },
    searchedFor: searchQuestion !== question ? searchQuestion : undefined,
  };
}

function titleFrom(question: string) {
  const oneLine = question.replace(/\s+/g, ' ');
  return oneLine.length > 60 ? `${oneLine.slice(0, 57)}…` : oneLine;
}
