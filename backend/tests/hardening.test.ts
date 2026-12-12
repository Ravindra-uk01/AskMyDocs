/**
 * Regression tests for production-hardening issues:
 *  1. an idle-connection error on the pg pool must not crash the process
 *  2. NUL characters in extracted text must not wedge ingestion (poison pill)
 *  3. malformed / oversized / NUL-containing requests are client errors (4xx), never 500
 */
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { db, pool } from '../src/db/client';
import { chunks, documentVersions, jobs } from '../src/db/schema';
import { processNextJob, recoverStaleJobs } from '../src/jobs/worker';
import { claimNextJob, enqueueJob, failJob } from '../src/repositories/job.repository';
import { FakeEmbeddingProvider, setEmbeddingProvider } from '../src/services/embedding/embedding.service';
import { chunkPages } from '../src/services/ingestion/chunker';
import { makePdf } from './fixtures/pdf';
import { app, deleteTestUsers, signupUser } from './helpers';

setEmbeddingProvider(new FakeEmbeddingProvider());

// Test switches: make the extractor emit NUL, or make ingestion throw a messy error.
const sw = vi.hoisted(() => ({ injectNul: false, failWith: null as Error | null }));
vi.mock('../src/services/ingestion/pdf-extractor', async (orig) => {
  const actual = await orig<typeof import('../src/services/ingestion/pdf-extractor')>();
  return {
    ...actual,
    extractPdf: async (...args: Parameters<typeof actual.extractPdf>) => {
      if (sw.failWith) throw sw.failWith;
      const result = await actual.extractPdf(...args);
      if (sw.injectNul) {
        result.pages = result.pages.map((p) => ({ ...p, text: p.text.slice(0, 8) + '\u0000' + p.text.slice(8) }));
      }
      return result;
    },
  };
});

afterAll(async () => {
  await db.delete(jobs);
  await deleteTestUsers();
  await pool.end();
});

const samplePdf = () =>
  makePdf([{ lines: ['Fee schedule', 'Basic plan costs Rs 499 per month', 'Late fee is Rs 50'] }]);

async function upload(cookie: string, name = 'doc.pdf') {
  return request(app)
    .post('/api/documents')
    .set('Cookie', cookie)
    .attach('files', await samplePdf(), { filename: name, contentType: 'application/pdf' });
}

async function drain() {
  while (await processNextJob()) {
    /* run all queued jobs */
  }
}

describe('database pool', () => {
  it('has an error listener, so a dropped idle connection cannot crash the process', () => {
    expect(pool.listenerCount('error')).toBeGreaterThan(0);
    expect(() => pool.emit('error', new Error('simulated idle connection drop'))).not.toThrow();
  });
});

describe('NUL characters in documents', () => {
  it('chunker strips them', () => {
    const out = chunkPages([{ pageNumber: 1, text: 'Fee\u0000 schedule\nBasic\u0000 plan' }]);
    expect(out.every((c) => !c.content.includes('\u0000'))).toBe(true);
    expect(out[0].content).toContain('Fee schedule');
  });

  it('a document whose extracted text contains NUL still becomes READY', async () => {
    const { cookie } = await signupUser('nul');
    sw.injectNul = true;
    try {
      const res = await upload(cookie);
      expect(res.status).toBe(202);
      await drain();
    } finally {
      sw.injectNul = false;
    }
    const [version] = await db.select().from(documentVersions).where(eq(documentVersions.id, res_versionId(await listVersions())));
    expect(version.status).toBe('READY');
    const rows = await db.select({ content: chunks.content }).from(chunks).where(eq(chunks.versionId, version.id));
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => !r.content.includes('\u0000'))).toBe(true);
  });
});

// The most recently created version (tests above create exactly one at a time).
async function listVersions() {
  const all = await db.select().from(documentVersions);
  return all.sort((a, b) => +b.createdAt - +a.createdAt);
}
const res_versionId = (v: { id: string }[]) => v[0].id;

describe('job failure handling', () => {
  it('failJob survives a NUL-containing / huge error message and stores a clean one', async () => {
    const id = await enqueueJob(db, 'INGEST_VERSION', { versionId: '00000000-0000-0000-0000-000000000000' });
    const job = (await claimNextJob(db))!;
    expect(job.id).toBe(id);
    await expect(failJob(db, job, 'boom \u0000 ' + 'x'.repeat(10_000))).resolves.toBeTypeOf('boolean');
    const [row] = await db.select().from(jobs).where(eq(jobs.id, id));
    expect(row.lastError).not.toContain('\u0000');
    expect(row.lastError!.length).toBeLessThanOrEqual(500);
  });

  it('an unexpected error whose message embeds document text is not stored or shown verbatim; the version ends FAILED and the job is not left RUNNING', async () => {
    const { cookie } = await signupUser('poison');
    const res = await upload(cookie, 'poison.pdf');
    expect(res.status).toBe(202);
    const versionId = (await listVersions())[0].id;

    const err = new Error('Failed query: insert into chunks ... params: SECRET-DOCUMENT-TEXT \u0000', {
      cause: new Error('invalid byte sequence for encoding "UTF8": 0x00'),
    });
    sw.failWith = err;
    try {
      for (let attempt = 0; attempt < 5; attempt++) {
        await db.update(jobs).set({ runAfter: new Date(0) }); // skip the backoff wait
        if (!(await processNextJob())) break;
      }
    } finally {
      sw.failWith = null;
    }
    const [version] = await db.select().from(documentVersions).where(eq(documentVersions.id, versionId));
    expect(version.status).toBe('FAILED');
    expect(version.error).not.toContain('SECRET-DOCUMENT-TEXT');
    const running = await db.select().from(jobs).where(eq(jobs.status, 'RUNNING'));
    expect(running).toHaveLength(0);
    const all = await db.select().from(jobs);
    expect(JSON.stringify(all.map((j) => j.lastError))).not.toContain('SECRET-DOCUMENT-TEXT');
  });

  it('a stuck RUNNING job is retried only up to max_attempts, then its version is marked FAILED', async () => {
    const { cookie } = await signupUser('stale');
    await upload(cookie, 'stale.pdf');
    const versionId = (await listVersions())[0].id;
    await db.update(jobs).set({ status: 'RUNNING', attempts: 3, maxAttempts: 3, lockedAt: new Date(Date.now() - 11 * 60_000) });
    await recoverStaleJobs();
    const [job] = await db.select().from(jobs);
    expect(job.status).toBe('FAILED');
    const [version] = await db.select().from(documentVersions).where(eq(documentVersions.id, versionId));
    expect(version.status).toBe('FAILED');

    // Below the limit it is simply re-queued.
    await db.update(jobs).set({ status: 'RUNNING', attempts: 1, lockedAt: new Date(Date.now() - 11 * 60_000) });
    await recoverStaleJobs();
    const [again] = await db.select().from(jobs);
    expect(again.status).toBe('QUEUED');
  });
});

describe('client errors are 4xx, not 500', () => {
  it('malformed JSON → 400', async () => {
    const res = await request(app).post('/api/auth/login').set('Content-Type', 'application/json').send('{"email": ');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_JSON');
  });

  it('JSON over 1 MB → 413', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ email: 'a@b.co', password: 'x'.repeat(1_100_000) }));
    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe('PAYLOAD_TOO_LARGE');
  });

  it('a question containing a NUL character → 400', async () => {
    const { cookie } = await signupUser('nulq');
    const res = await request(app).post('/api/chat').set('Cookie', cookie).send({ question: 'hello\u0000world' });
    expect(res.status).toBe(400);
  });

  it('a NUL character anywhere in a JSON body (e.g. sign-up name) → 400', async () => {
    const res = await request(app)
      .post('/api/auth/signup')
      .send({ name: 'Ra\u0000vi', email: 'nul-name@test.local', password: 'correct-horse-battery' });
    expect(res.status).toBe(400);
  });
});
