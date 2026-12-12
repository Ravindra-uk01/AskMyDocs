import { env } from '../../config/env';

export type ChatMessage = { role: 'system' | 'user' | 'assistant'; content: string };

export interface LlmProvider {
  readonly name: string;
  complete(messages: ChatMessage[], opts?: { maxTokens?: number }): Promise<string>;
}

/** Retryable provider failure (rate limit, outage, timeout). */
export class LlmUnavailableError extends Error {}

// ---------- OpenAI (Chat Completions) ----------

const MAX_ATTEMPTS = 3;

export class OpenAIChatProvider implements LlmProvider {
  readonly name = 'openai';
  constructor(
    private readonly apiKey: string,
    private readonly model: string,
  ) {}

  async complete(messages: ChatMessage[], opts: { maxTokens?: number } = {}): Promise<string> {
    let lastError = '';
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      try {
        const res = await fetch('https://api.openai.com/v1/chat/completions', {
          method: 'POST',
          headers: { Authorization: `Bearer ${this.apiKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: this.model,
            messages,
            max_completion_tokens: opts.maxTokens ?? 800,
          }),
          signal: AbortSignal.timeout(env.OPENAI_TIMEOUT_MS),
        });
        if (res.ok) {
          const json = (await res.json()) as { choices: { message: { content: string | null } }[] };
          return json.choices[0]?.message?.content?.trim() ?? '';
        }
        lastError = `HTTP ${res.status}`;
        if (res.status !== 429 && res.status < 500) {
          const body = await res.text().catch(() => '');
          throw new Error(
            `Chat request rejected (${lastError}). Check OPENAI_API_KEY and OPENAI_CHAT_MODEL. ${body.slice(0, 200)}`,
          );
        }
      } catch (err) {
        if (err instanceof Error && err.message.startsWith('Chat request rejected')) throw err;
        lastError = err instanceof Error ? err.message : String(err);
      }
      if (attempt < MAX_ATTEMPTS) await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
    }
    throw new LlmUnavailableError(`Answer service unavailable (${lastError}). Please try again.`);
  }
}

// ---------- Fake (tests only) ----------

/**
 * Deterministic stand-in for tests. Records every prompt it receives (so tests can prove which
 * document text reached the model) and either returns a scripted reply or quotes the first
 * document it was given, citing it as [1].
 */
export class FakeLlmProvider implements LlmProvider {
  readonly name = 'fake';
  calls: ChatMessage[][] = [];
  private scripted: string[] = [];
  /** Optional: compute the reply from the prompt (e.g. cite whichever excerpt holds a fact). */
  responder: ((messages: ChatMessage[]) => string) | null = null;

  /** Queue exact replies for the next calls. */
  reply(...texts: string[]) {
    this.scripted.push(...texts);
  }

  async complete(messages: ChatMessage[]): Promise<string> {
    this.calls.push(messages);
    const next = this.scripted.shift();
    if (next !== undefined) return next;
    if (this.responder) return this.responder(messages);
    const last = messages[messages.length - 1]?.content ?? '';
    if (last.startsWith('Rewrite')) return last.split('\n').pop() ?? '';
    const firstDoc = last.match(/<document index="1"[^>]*>\n([\s\S]*?)\n<\/document>/);
    if (!firstDoc) return 'NOT_FOUND';
    const sentence = firstDoc[1].split('\n')[0];
    return `${sentence} [1]`;
  }
}

// ---------- Selection ----------

let provider: LlmProvider | null = null;

export function getLlmProvider(): LlmProvider {
  if (provider) return provider;
  if (env.LLM_PROVIDER === 'fake') provider = new FakeLlmProvider();
  else {
    if (!env.OPENAI_API_KEY) throw new LlmUnavailableError('OPENAI_API_KEY is not set, so questions cannot be answered yet.');
    provider = new OpenAIChatProvider(env.OPENAI_API_KEY, env.OPENAI_CHAT_MODEL);
  }
  return provider;
}

/** Tests only. */
export function setLlmProvider(p: LlmProvider | null) {
  provider = p;
}
