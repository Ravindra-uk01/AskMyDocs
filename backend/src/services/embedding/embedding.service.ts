import { createHash } from 'node:crypto';
import { env } from '../../config/env';
import { EMBEDDING_DIMENSIONS } from '../../db/schema';

export interface EmbeddingProvider {
  readonly name: string;
  /** Returns one vector per input, in the same order. */
  embed(texts: string[]): Promise<number[][]>;
}

/** Thrown for API failures that are worth retrying later (rate limits, outages, timeouts). */
export class EmbeddingUnavailableError extends Error {}

// ---------- OpenAI ----------

const OPENAI_BATCH = 96; // inputs per request
const MAX_ATTEMPTS = 4;

export class OpenAIEmbeddingProvider implements EmbeddingProvider {
  readonly name = 'openai';

  constructor(
    private readonly apiKey: string,
    private readonly model: string,
  ) {}

  async embed(texts: string[]): Promise<number[][]> {
    const out: number[][] = [];
    for (let i = 0; i < texts.length; i += OPENAI_BATCH) {
      out.push(...(await this.embedBatch(texts.slice(i, i + OPENAI_BATCH))));
    }
    return out;
  }

  private async embedBatch(input: string[]): Promise<number[][]> {
    let lastError = '';
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      try {
        const res = await fetch('https://api.openai.com/v1/embeddings', {
          method: 'POST',
          headers: { Authorization: `Bearer ${this.apiKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: this.model, input, dimensions: EMBEDDING_DIMENSIONS }),
          signal: AbortSignal.timeout(env.OPENAI_TIMEOUT_MS),
        });
        if (res.ok) {
          const json = (await res.json()) as { data: { index: number; embedding: number[] }[] };
          const vectors = json.data.sort((a, b) => a.index - b.index).map((d) => d.embedding);
          if (vectors.length !== input.length || vectors.some((v) => v.length !== EMBEDDING_DIMENSIONS)) {
            throw new Error('Embedding API returned an unexpected shape');
          }
          return vectors;
        }
        lastError = `HTTP ${res.status}`;
        // 4xx other than 429 = our request is wrong (bad key, bad model): don't retry.
        if (res.status !== 429 && res.status < 500) {
          throw new Error(`Embedding request rejected (${lastError}). Check OPENAI_API_KEY and EMBEDDING_MODEL.`);
        }
      } catch (err) {
        if (err instanceof Error && err.message.startsWith('Embedding request rejected')) throw err;
        lastError = err instanceof Error ? err.message : String(err);
      }
      if (attempt < MAX_ATTEMPTS) await sleep(500 * 2 ** attempt + Math.random() * 250);
    }
    throw new EmbeddingUnavailableError(`Embedding API unavailable after ${MAX_ATTEMPTS} attempts (${lastError})`);
  }
}

// ---------- Fake (tests only) ----------

/**
 * Deterministic, offline "embedding": hashed bag of words, L2-normalised.
 * Texts sharing words get similar vectors, which is enough to test retrieval
 * plumbing without API calls. Never used in production (env.ts refuses it).
 */
export class FakeEmbeddingProvider implements EmbeddingProvider {
  readonly name = 'fake';
  failNextCalls = 0; // tests can simulate an outage

  async embed(texts: string[]): Promise<number[][]> {
    if (this.failNextCalls > 0) {
      this.failNextCalls--;
      throw new EmbeddingUnavailableError('Simulated embedding outage');
    }
    return texts.map(fakeVector);
  }
}

// Filler words carry no meaning; counting them made unrelated texts look similar ("the", "of").
const STOPWORDS = new Set(
  'a an the and or but of to in on at by for with from as is are was were be been it its this that these those what which who whom whose how when where why do does did can could will would shall should may might must i you he she we they my your our their me him her us them not no yes if then than so there here about into over under again all any some each per'.split(' '),
);

export function fakeVector(text: string): number[] {
  const v = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
  const words = (text.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((w) => !STOPWORDS.has(w));
  for (const w of words) {
    const h = createHash('md5').update(w).digest();
    v[h.readUInt32LE(0) % EMBEDDING_DIMENSIONS] += 1;
  }
  const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
  return v.map((x) => x / norm || 0.0001); // avoid an all-zero vector (cosine undefined)
}

// ---------- Selection ----------

let provider: EmbeddingProvider | null = null;

export function getEmbeddingProvider(): EmbeddingProvider {
  if (provider) return provider;
  if (env.EMBEDDING_PROVIDER === 'fake') {
    provider = new FakeEmbeddingProvider();
  } else {
    if (!env.OPENAI_API_KEY) {
      throw new EmbeddingUnavailableError('OPENAI_API_KEY is not set, so documents cannot be indexed or searched yet.');
    }
    provider = new OpenAIEmbeddingProvider(env.OPENAI_API_KEY, env.EMBEDDING_MODEL);
  }
  return provider;
}

/** Tests only. */
export function setEmbeddingProvider(p: EmbeddingProvider | null) {
  provider = p;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
