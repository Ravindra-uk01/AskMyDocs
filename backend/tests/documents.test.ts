import { and, count, eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { db, pool } from '../src/db/client';
import { chunks, documentVersions, documents, jobs, storageCleanup } from '../src/db/schema';
import { processNextJob, processStorageCleanup } from '../src/jobs/worker';
import { keywordSearch, vectorSearch } from '../src/repositories/chunk.repository';
import {
  FakeEmbeddingProvider,
  fakeVector,
  setEmbeddingProvider,
} from '../src/services/embedding/embedding.service';
import { ingestVersion } from '../src/services/ingestion/ingestion.service';
import { getStorage } from '../src/services/storage/storage.service';
import { makePdf, simpleDoc } from './fixtures/pdf';
import { app, deleteTestUsers, signupUser } from './helpers';

const fake = new FakeEmbeddingProvider();
setEmbeddingProvider(fake);

afterAll(async () => {
  await deleteTestUsers();
  await pool.end();
});

/** Runs queued jobs until the queue is empty, then the file cleanup loop. */
async function runWorker() {
  while (await processNextJob()) {
    /* drain */
  }
  await processStorageCleanup();
}

function upload(cookie: string, files: { name: string; data: Buffer }[]) {
  let req = request(app).post('/api/documents').set('Cookie', cookie);
  for (const f of files) req = req.attach('files', f.data, { filename: f.name, contentType: 'application/pdf' });
  return req;
}

function uploadVersion(cookie: string, id: string, data: Buffer, name = 'v.pdf') {
  return request(app)
    .post(`/api/documents/${id}/versions`)
    .set('Cookie', cookie)
    .attach('file', data, { filename: name, contentType: 'application/pdf' });
}

const fileExists = (key: string) => getStorage().exists(key);

async function versionsOf(documentId: string) {
  return db.select().from(documentVersions).where(eq(documentVersions.documentId, documentId));
}

const feesPdf = () =>
  makePdf([
    { lines: ['Pricing overview', 'Our plans are billed monthly.'] },
    {
      lines: [
        'Fee schedule',
        { cells: ['Plan', 'Monthly fee', 'Late fee'] },
        { cells: ['Basic', 'Rs 499', 'Rs 50'] },
        { cells: ['Premium', 'Rs 999', 'Rs 100'] },
      ],
    },
  ]);

describe('upload → ingest → search', () => {
  it('accepts a PDF, indexes it in the background and makes it searchable with page numbers', async () => {
    const { cookie, user } = await signupUser('ingest');
    const res = await upload(cookie, [{ name: 'Fees.pdf', data: await feesPdf() }]);

    expect(res.status).toBe(202);
    const doc = res.body.documents[0];
    expect(doc.title).toBe('Fees.pdf');
    expect(doc.latestVersion.status).toBe('QUEUED');
    expect(doc.currentVersion).toBeNull();

    // Not searchable until indexed.
    expect(await keywordSearch(db, 'Premium', { userId: user.id })).toHaveLength(0);

    await runWorker();

    const after = await request(app).get(`/api/documents/${doc.id}`).set('Cookie', cookie);
    expect(after.body.document.latestVersion.status).toBe('READY');
    expect(after.body.document.currentVersion).toMatchObject({ versionNo: 1, pageCount: 2 });

    // The table row survives intact, on page 2.
    const hits = await keywordSearch(db, 'Premium late fee', { userId: user.id });
    expect(hits[0]).toMatchObject({ documentTitle: 'Fees.pdf', pageNumber: 2 });
    expect(hits[0].content).toContain('Premium | Rs 999 | Rs 100');

    const vec = await vectorSearch(db, fakeVector('Fees.pdf page 2 Premium Rs 999 late fee'), { userId: user.id });
    expect(vec[0].pageNumber).toBe(2);
  });

  it('serves the original file back to its owner, unchanged', async () => {
    const { cookie } = await signupUser('file');
    const pdf = await feesPdf();
    const { body } = await upload(cookie, [{ name: 'रिपोर्ट 2026.pdf', data: pdf }]);
    const doc = body.documents[0];
    expect(doc.title).toBe('रिपोर्ट 2026.pdf'); // UTF-8 names survive multipart

    const res = await request(app)
      .get(`/api/documents/${doc.id}/file`)
      .set('Cookie', cookie)
      .buffer(true)
      .parse((r, cb) => {
        const parts: Buffer[] = [];
        r.on('data', (c: Buffer) => parts.push(c));
        r.on('end', () => cb(null, Buffer.concat(parts)));
      });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.headers['content-disposition']).toContain(encodeURIComponent('रिपोर्ट 2026.pdf'));
    expect(Buffer.compare(res.body as Buffer, pdf)).toBe(0);
  });
});

describe('upload validation', () => {
  it('requires login', async () => {
    const res = await upload('', [{ name: 'a.pdf', data: await feesPdf() }]);
    expect(res.status).toBe(401);
  });

  it('rejects files that are not PDFs, whatever their name', async () => {
    const { cookie } = await signupUser('notpdf');
    const res = await upload(cookie, [{ name: 'evil.pdf', data: Buffer.from('<html>not a pdf</html>') }]);
    expect(res.status).toBe(400);
    expect(res.body.error.message).toContain('is not a PDF');
  });

  it('rejects files over the size limit', async () => {
    const { cookie } = await signupUser('big');
    const big = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(21 * 1024 * 1024)]);
    const res = await upload(cookie, [{ name: 'big.pdf', data: big }]);
    expect(res.status).toBe(413);
  });

  it('rejects an identical re-upload', async () => {
    const { cookie } = await signupUser('dupfile');
    const pdf = await feesPdf();
    expect((await upload(cookie, [{ name: 'a.pdf', data: pdf }])).status).toBe(202);
    const again = await upload(cookie, [{ name: 'copy.pdf', data: pdf }]);
    expect(again.status).toBe(409);
    expect(again.body.error.message).toContain('identical to "a.pdf"');
  });

  it('accepts the good files of a mixed batch and reports the bad ones', async () => {
    const { cookie } = await signupUser('mixed');
    const res = await upload(cookie, [
      { name: 'good.pdf', data: await simpleDoc([['Good content here for testing.']]) },
      { name: 'bad.pdf', data: Buffer.from('nope') },
    ]);
    expect(res.status).toBe(202);
    expect(res.body.documents.map((d: { title: string }) => d.title)).toEqual(['good.pdf']);
    expect(res.body.errors).toEqual([{ filename: 'bad.pdf', message: expect.stringContaining('not a PDF') }]);
  });
});

describe('privacy between users', () => {
  it("never exposes one user's documents, files or content to another", async () => {
    const alice = await signupUser('alice-docs');
    const bob = await signupUser('bob-docs');
    const { body } = await upload(alice.cookie, [{ name: 'Alice-secret.pdf', data: await feesPdf() }]);
    const id = body.documents[0].id;
    await runWorker();

    const bobList = await request(app).get('/api/documents').set('Cookie', bob.cookie);
    expect(bobList.body.documents).toEqual([]);

    for (const [method, url] of [
      ['get', `/api/documents/${id}`],
      ['get', `/api/documents/${id}/file`],
      ['delete', `/api/documents/${id}`],
    ] as const) {
      const res = await request(app)[method](url).set('Cookie', bob.cookie);
      expect(res.status, `${method} ${url}`).toBe(404);
    }
    const ver = await uploadVersion(bob.cookie, id, await simpleDoc([['Bob tries to overwrite.']]));
    expect(ver.status).toBe(404);

    // Bob's searches never see Alice's chunks, even with a matching query.
    expect(await keywordSearch(db, 'Premium Rs 999', { userId: bob.user.id })).toHaveLength(0);
    expect(await vectorSearch(db, fakeVector('Premium Rs 999'), { userId: bob.user.id })).toHaveLength(0);
    // Asking for Alice's document id explicitly doesn't help either.
    expect(await keywordSearch(db, 'Premium', { userId: bob.user.id, documentIds: [id] })).toHaveLength(0);

    // Alice still has everything.
    const aliceDoc = await request(app).get(`/api/documents/${id}`).set('Cookie', alice.cookie);
    expect(aliceDoc.status).toBe(200);
  });

  it('answers 404 (not 500) for malformed ids', async () => {
    const { cookie } = await signupUser('badid');
    const res = await request(app).get('/api/documents/not-a-uuid').set('Cookie', cookie);
    expect(res.status).toBe(404);
  });
});

describe('versioning', () => {
  it('switches to the new version and removes the old content completely', async () => {
    const { cookie, user } = await signupUser('versions');
    const v1 = await simpleDoc([['Refunds are processed within 14 days of the request.']], 'Policy');
    const v2 = await simpleDoc([['Refunds are processed within 30 days of the request.']], 'Policy');
    const id = (await upload(cookie, [{ name: 'Refund policy.pdf', data: v1 }])).body.documents[0].id;
    await runWorker();
    expect((await keywordSearch(db, '14 days', { userId: user.id }))[0].content).toContain('14 days');

    const up = await uploadVersion(cookie, id, v2, 'Refund policy 2026.pdf');
    expect(up.status).toBe(202);
    expect(up.body.document.latestVersion).toMatchObject({ versionNo: 2, status: 'QUEUED' });
    // Until v2 is ready, v1 keeps answering.
    expect(up.body.document.currentVersion.versionNo).toBe(1);
    // The new file's name is recorded on its version, but the document keeps the current name until v2 is ready.
    expect(up.body.document.title).toBe('Refund policy.pdf');
    expect(up.body.document.latestVersion.fileName).toBe('Refund policy 2026.pdf');
    expect(await keywordSearch(db, '14 days', { userId: user.id })).toHaveLength(1);

    await runWorker();

    const [old, current] = (await versionsOf(id)).sort((a, b) => a.versionNo - b.versionNo);
    expect(old.status).toBe('SUPERSEDED');
    expect(current.status).toBe('READY');
    const [doc] = await db.select().from(documents).where(eq(documents.id, id));
    expect(doc.currentVersionId).toBe(current.id);
    // Once v2 is current, the document is shown under the new file's name; history keeps both.
    expect(doc.title).toBe('Refund policy 2026.pdf');
    expect([old.fileName, current.fileName]).toEqual(['Refund policy.pdf', 'Refund policy 2026.pdf']);
    expect((await keywordSearch(db, '30 days', { userId: user.id }))[0].documentTitle).toBe('Refund policy 2026.pdf');

    // Old text is gone from every index; only the new text is found.
    expect(await keywordSearch(db, '14 days', { userId: user.id })).toHaveLength(0);
    expect((await keywordSearch(db, '30 days', { userId: user.id }))[0].versionId).toBe(current.id);
    const [{ n }] = await db.select({ n: count() }).from(chunks).where(eq(chunks.versionId, old.id));
    expect(n).toBe(0);
    // The old file is deleted from storage.
    expect(await fileExists(old.storageKey)).toBe(false);
    expect(await fileExists(current.storageKey)).toBe(true);
  });

  it('rejects a new version identical to the current one', async () => {
    const { cookie } = await signupUser('samever');
    const pdf = await simpleDoc([['Unchanged content of the document.']]);
    const id = (await upload(cookie, [{ name: 'a.pdf', data: pdf }])).body.documents[0].id;
    const res = await uploadVersion(cookie, id, pdf);
    expect(res.status).toBe(409);
  });

  it('keeps the previous version when a new version fails to process', async () => {
    const { cookie, user } = await signupUser('failv2');
    const id = (
      await upload(cookie, [{ name: 'a.pdf', data: await simpleDoc([['Warranty lasts two years.']]) }])
    ).body.documents[0].id;
    await runWorker();

    const scanned = await makePdf([{ lines: [] }, { lines: [] }]); // no text, like a scan
    await uploadVersion(cookie, id, scanned, 'scanned-v2.pdf');
    await runWorker();

    const res = await request(app).get(`/api/documents/${id}`).set('Cookie', cookie);
    expect(res.body.document.latestVersion.status).toBe('FAILED');
    expect(res.body.document.latestVersion.error).toContain('scanned');
    expect(res.body.document.currentVersion.versionNo).toBe(1);
    expect(res.body.document.title).toBe('a.pdf'); // a failed version never renames the document
    expect(await keywordSearch(db, 'warranty', { userId: user.id })).toHaveLength(1);
  });

  it('retries after an embedding outage instead of failing', async () => {
    const { cookie } = await signupUser('outage');
    const id = (
      await upload(cookie, [{ name: 'a.pdf', data: await simpleDoc([['Office hours are nine to five.']]) }])
    ).body.documents[0].id;
    const [version] = await versionsOf(id);

    fake.failNextCalls = 1;
    await runWorker();
    const [job] = await db.select().from(jobs).where(eq(jobs.payload, { versionId: version.id }));
    expect(job.status).toBe('QUEUED'); // re-queued with backoff
    expect(job.lastError).toContain('Simulated embedding outage');
    expect((await versionsOf(id))[0].status).toBe('PROCESSING');

    await db.update(jobs).set({ runAfter: new Date() }).where(eq(jobs.id, job.id)); // skip the wait
    await runWorker();
    expect((await versionsOf(id))[0].status).toBe('READY');
  });

  it('never lets an older version replace a newer one that finished first', async () => {
    const { cookie, user } = await signupUser('order');
    const id = (
      await upload(cookie, [{ name: 'a.pdf', data: await simpleDoc([['Version one text about apples.']]) }])
    ).body.documents[0].id;
    await runWorker();
    await uploadVersion(cookie, id, await simpleDoc([['Version two text about bananas.']]), 'two.pdf');
    await uploadVersion(cookie, id, await simpleDoc([['Version three text about cherries.']]), 'three.pdf');
    const byNo = Object.fromEntries((await versionsOf(id)).map((v) => [v.versionNo, v]));

    // v3 finishes before v2.
    expect(await ingestVersion(byNo[3].id)).toBe('ready');
    expect(await ingestVersion(byNo[2].id)).toBe('superseded');

    const [doc] = await db.select().from(documents).where(eq(documents.id, id));
    expect(doc.currentVersionId).toBe(byNo[3].id);
    expect(doc.title).toBe('three.pdf'); // the late, outdated v2 doesn't rename it back
    expect(await keywordSearch(db, 'bananas', { userId: user.id })).toHaveLength(0);
    expect(await keywordSearch(db, 'apples', { userId: user.id })).toHaveLength(0);
    expect(await keywordSearch(db, 'cherries', { userId: user.id })).toHaveLength(1);
    await runWorker(); // remaining queued jobs are no-ops
  });
});

describe('deletion', () => {
  it('removes the document, every version, every chunk and every file', async () => {
    const { cookie, user } = await signupUser('delete');
    const id = (
      await upload(cookie, [{ name: 'a.pdf', data: await simpleDoc([['Delete me: secret project codename.']]) }])
    ).body.documents[0].id;
    await runWorker();
    await uploadVersion(cookie, id, await simpleDoc([['Delete me too: second version codename.']]));
    // v2 still queued when we delete: its job must be cancelled.
    const versions = await versionsOf(id);
    expect(versions).toHaveLength(2);

    const res = await request(app).delete(`/api/documents/${id}`).set('Cookie', cookie);
    expect(res.status).toBe(204);

    expect(await db.select().from(documents).where(eq(documents.id, id))).toHaveLength(0);
    expect(await versionsOf(id)).toHaveLength(0);
    const [{ n }] = await db.select({ n: count() }).from(chunks).where(eq(chunks.documentId, id));
    expect(n).toBe(0);
    for (const v of versions) expect(await fileExists(v.storageKey)).toBe(false);
    const pending = await db
      .select()
      .from(jobs)
      .where(and(eq(jobs.payload, { versionId: versions[1].id }), eq(jobs.status, 'QUEUED')));
    expect(pending).toHaveLength(0);
    const leftovers = await db.select().from(storageCleanup);
    expect(leftovers.filter((l) => versions.some((v) => v.storageKey === l.storageKey))).toHaveLength(0);

    expect(await keywordSearch(db, 'codename', { userId: user.id })).toHaveLength(0);
    expect((await request(app).get(`/api/documents/${id}`).set('Cookie', cookie)).status).toBe(404);
    expect((await request(app).delete(`/api/documents/${id}`).set('Cookie', cookie)).status).toBe(404);
    await runWorker(); // nothing left to do, must not throw
  });
});
