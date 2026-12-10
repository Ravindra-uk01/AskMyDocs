/**
 * Calibrates RETRIEVAL_MIN_SIMILARITY for the configured embedding model.
 *
 *   npm run calibrate            (uses OPENAI_API_KEY from .env; costs a fraction of a cent)
 *
 * Embeds the e2e fixture PDFs and two sets of questions: ones the documents answer and ones
 * they don't. Prints the best similarity for each question and suggests a threshold between
 * the two groups. Needs no database.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { env } from '../config/env';
import { getEmbeddingProvider } from '../services/embedding/embedding.service';
import { chunkPages, embeddingInput } from '../services/ingestion/chunker';
import { extractPdf } from '../services/ingestion/pdf-extractor';

const FIXTURES = path.resolve(__dirname, '../../../e2e/fixtures');

const ANSWERABLE = [
  'What is the late fee for the Premium plan?',
  'How much does the Basic plan cost per month?',
  'How many days do refunds take?',
  'How are the plans billed?',
  'Who do I contact for help with a refund?',
];
const UNANSWERABLE = [
  'Who won the football world cup in 1983?',
  'What is the capital of France?',
  'What is the notice period for resigning?',
  'How many vacation days do employees get?',
  'What is the company’s data retention policy?',
];

const cosine = (a: number[], b: number[]) => a.reduce((s, x, i) => s + x * b[i], 0);

async function main() {
  console.log(`Embedding model: ${env.EMBEDDING_PROVIDER}/${env.EMBEDDING_MODEL}\n`);
  const chunks: string[] = [];
  for (const file of ['fees.pdf', 'policy-v1.pdf']) {
    const pdf = await extractPdf(readFileSync(path.join(FIXTURES, file)), 300);
    for (const c of chunkPages(pdf.pages.filter((p) => !p.scanned))) chunks.push(embeddingInput(file, c));
  }

  const provider = getEmbeddingProvider();
  const chunkVectors = await provider.embed(chunks);
  const questions = [...ANSWERABLE, ...UNANSWERABLE];
  const questionVectors = await provider.embed(questions);
  const best = questionVectors.map((q) => Math.max(...chunkVectors.map((c) => cosine(q, c))));

  const show = (label: string, list: string[], offset: number) => {
    console.log(label);
    list.forEach((q, i) => console.log(`  ${best[offset + i].toFixed(3)}  ${q}`));
  };
  show('Answerable (should be ABOVE the threshold):', ANSWERABLE, 0);
  show('\nNot answerable (should be BELOW the threshold):', UNANSWERABLE, ANSWERABLE.length);

  const minAnswerable = Math.min(...best.slice(0, ANSWERABLE.length));
  const maxUnanswerable = Math.max(...best.slice(ANSWERABLE.length));
  console.log(`\nLowest answerable: ${minAnswerable.toFixed(3)}   Highest unanswerable: ${maxUnanswerable.toFixed(3)}`);
  if (minAnswerable > maxUnanswerable) {
    // Lean low: the model's NOT_FOUND reply and the citation check are a second line of defence,
    // so a false "relevant" costs one cheap LLM call, while a false refusal hides a real answer.
    const suggested = maxUnanswerable + (minAnswerable - maxUnanswerable) * 0.4;
    console.log(`Suggested RETRIEVAL_MIN_SIMILARITY=${suggested.toFixed(2)}  (current: ${env.RETRIEVAL_MIN_SIMILARITY})`);
  } else {
    console.log('The groups overlap: keep a low threshold and rely on NOT_FOUND + citation checks.');
    console.log(`Suggested RETRIEVAL_MIN_SIMILARITY=${(minAnswerable * 0.9).toFixed(2)}`);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
