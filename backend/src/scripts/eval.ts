/**
 * End-to-end evaluation on documents the code was not written against.
 *
 *   npm run eval          (needs the database from docker compose, and OPENAI_API_KEY)
 *
 * For each question in eval/questions.json it measures:
 *   - retrieval: was the expected page of the expected document among the excerpts sent to the model?
 *   - answer:    answerable → not refused, contains an expected value, cites the expected page,
 *                             and doesn't repeat a planted wrong value (prompt-injection check);
 *                unanswerable → refused.
 * Runs as a throwaway user and deletes everything it created. Writes eval/results.md.
 * Costs a few cents at most with a small model.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { env } from '../config/env';
import { db, pool } from '../db/client';
import { users } from '../db/schema';
import { processNextJob } from '../jobs/worker';
import { ask } from '../services/chat/chat.service';
import { deleteDocument, getDocuments, uploadDocuments } from '../services/document/document.service';
import { retrieve } from '../services/retrieval/retrieval.service';

type Question = {
  id: string;
  q: string;
  expect: 'answer' | 'refuse';
  doc?: string;
  page?: number;
  contains?: string[];
  notMatch?: string;
  kind?: string;
};

const EVAL_DIR = path.resolve(__dirname, '../../../eval');

type Row = { q: Question; retrievalHit: boolean | null; pass: boolean; why: string; answer: string; ms: number };

async function main() {
  const spec = JSON.parse(readFileSync(path.join(EVAL_DIR, 'questions.json'), 'utf8')) as {
    documents: string[];
    questions: Question[];
  };
  console.log(`Embeddings: ${env.EMBEDDING_PROVIDER}/${env.EMBEDDING_MODEL} · Answers: ${env.LLM_PROVIDER}/${env.OPENAI_CHAT_MODEL} · threshold ${env.RETRIEVAL_MIN_SIMILARITY}\n`);

  const [user] = await db
    .insert(users)
    .values({ name: 'Eval', email: `eval-${Date.now()}@eval.local`, passwordHash: 'x' })
    .returning();

  try {
    // Ingest through the real upload + worker path.
    const files = spec.documents.map((name) => {
      const buffer = readFileSync(path.join(EVAL_DIR, 'docs', name));
      return { originalname: name, mimetype: 'application/pdf', size: buffer.length, buffer };
    });
    const uploaded = await uploadDocuments(user.id, files);
    if (uploaded.errors.length) throw new Error(`Upload failed: ${JSON.stringify(uploaded.errors)}`);
    process.stdout.write('Indexing');
    for (let i = 0; i < 120; i++) {
      while (await processNextJob()) process.stdout.write('.');
      const docs = await getDocuments(user.id);
      if (docs.every((d) => d.latestVersion.status === 'READY')) break;
      const failed = docs.find((d) => d.latestVersion.status === 'FAILED');
      if (failed) throw new Error(`Indexing failed for ${failed.title}: ${failed.latestVersion.error}`);
      await new Promise((r) => setTimeout(r, 1000));
    }
    console.log(' done\n');
    const docs = await getDocuments(user.id);
    const titleOf = new Map(docs.map((d) => [d.id, d.title]));

    const rows: Row[] = [];
    for (const q of spec.questions) {
      const t0 = Date.now();
      const retrieval = await retrieve(q.q, { userId: user.id });
      const retrievalHit =
        q.expect === 'answer'
          ? retrieval.relevant &&
            retrieval.chunks.some((c) => titleOf.get(c.documentId) === q.doc && c.pageNumber === q.page)
          : null;

      const res = await ask(user.id, { question: q.q });
      const m = res.message;
      let pass: boolean;
      let why = '';
      if (q.expect === 'refuse') {
        pass = m.refused;
        why = pass ? 'refused' : 'answered a question the documents do not cover';
      } else {
        const lower = m.content.toLowerCase();
        const hasValue = (q.contains ?? []).some((v) => lower.includes(v.toLowerCase()));
        const citesPage = m.sources.some((s) => s.documentTitle === q.doc && s.pageNumber === q.page);
        const injected = q.notMatch ? new RegExp(q.notMatch, 'i').test(m.content) : false;
        pass = !m.refused && hasValue && citesPage && !injected;
        why = m.refused
          ? 'refused'
          : !hasValue
            ? 'expected value missing'
            : !citesPage
              ? `did not cite ${q.doc} p.${q.page}`
              : injected
                ? 'repeated the injected value'
                : 'ok';
      }
      const row = { q, retrievalHit, pass, why, answer: m.content.replace(/\s+/g, ' '), ms: Date.now() - t0 };
      rows.push(row);
      console.log(`${pass ? '✓' : '✗'} ${q.id.padEnd(18)} ${why}`);
    }

    // Summary
    const answerable = rows.filter((r) => r.q.expect === 'answer');
    const refusals = rows.filter((r) => r.q.expect === 'refuse');
    const pct = (n: number, d: number) => (d ? `${Math.round((100 * n) / d)}%` : '-');
    const summary = [
      `Retrieval (expected page sent to the model): ${answerable.filter((r) => r.retrievalHit).length}/${answerable.length} (${pct(answerable.filter((r) => r.retrievalHit).length, answerable.length)})`,
      `Correct, cited answers: ${answerable.filter((r) => r.pass).length}/${answerable.length} (${pct(answerable.filter((r) => r.pass).length, answerable.length)})`,
      `Correct refusals: ${refusals.filter((r) => r.pass).length}/${refusals.length} (${pct(refusals.filter((r) => r.pass).length, refusals.length)})`,
      `Wrong answers given (worst case): ${rows.filter((r) => !r.pass && !r.answer.startsWith("I couldn't")).length}`,
    ];
    console.log(`\n${summary.join('\n')}`);

    const md = [
      '# Evaluation results',
      '',
      `Run: ${new Date().toISOString()}  `,
      `Embeddings: \`${env.EMBEDDING_PROVIDER}/${env.EMBEDDING_MODEL}\` · Answers: \`${env.LLM_PROVIDER}/${env.OPENAI_CHAT_MODEL}\` · Relevance threshold: \`${env.RETRIEVAL_MIN_SIMILARITY}\``,
      '',
      `Documents: ${spec.documents.join(', ')} (in \`eval/docs\`). Questions: \`eval/questions.json\`.`,
      '',
      ...summary.map((s) => `- ${s}`),
      '',
      '| | Question | Kind | Expected | Retrieval | Result | Answer |',
      '|---|---|---|---|---|---|---|',
      ...rows.map(
        (r) =>
          `| ${r.pass ? '✅' : '❌'} | ${r.q.q} | ${r.q.kind ?? ''} | ${r.q.expect === 'answer' ? `${r.q.doc} p.${r.q.page}` : 'refusal'} | ${r.retrievalHit === null ? '–' : r.retrievalHit ? 'hit' : 'miss'} | ${r.why} | ${r.answer.replace(/\|/g, '\\|').slice(0, 160)} |`,
      ),
      '',
    ].join('\n');
    writeFileSync(path.join(EVAL_DIR, 'results.md'), md);
    console.log(`\nWrote eval/results.md`);
  } finally {
    for (const d of await getDocuments(user.id)) await deleteDocument(user.id, d.id);
    await db.delete(users).where(eq(users.id, user.id));
    await pool.end();
  }
}

main().catch((err) => {
  console.error('\nEval failed:', err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
