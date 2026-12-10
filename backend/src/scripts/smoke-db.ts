/**
 * Phase 0 smoke test: proves pgvector, full-text search, ownership filtering,
 * current-version filtering and cascade deletion all work against a real database.
 *
 *   npm run smoke
 *
 * It creates two throwaway users, checks the results, and deletes everything it made.
 */
import assert from 'node:assert/strict';
import { count, eq } from 'drizzle-orm';
import { db, pool } from '../db/client';
import { EMBEDDING_DIMENSIONS, chunks, documentVersions, documents, users } from '../db/schema';
import { keywordSearch, vectorSearch } from '../repositories/chunk.repository';

/** A fake embedding pointing mostly along one axis, so similarity is predictable. */
function fakeEmbedding(axis: number): number[] {
  const v = Array.from({ length: EMBEDDING_DIMENSIONS }, () => 0.001);
  v[axis] = 1;
  return v;
}

async function makeUserWithDoc(label: string, content: string, axis: number) {
  const [user] = await db
    .insert(users)
    .values({ name: label, email: `${label}-${Date.now()}@smoke.test`, passwordHash: 'x' })
    .returning();
  const [doc] = await db
    .insert(documents)
    .values({ userId: user.id, title: `${label}.pdf`, mimeType: 'application/pdf' })
    .returning();
  const [v1] = await db
    .insert(documentVersions)
    .values({
      documentId: doc.id,
      userId: user.id,
      versionNo: 1,
      fileHash: 'h1',
      storageKey: 'k1',
      sizeBytes: 1,
      status: 'READY',
    })
    .returning();
  await db.update(documents).set({ currentVersionId: v1.id }).where(eq(documents.id, doc.id));
  await db.insert(chunks).values({
    userId: user.id,
    documentId: doc.id,
    versionId: v1.id,
    pageNumber: 3,
    chunkIndex: 0,
    content,
    embedding: fakeEmbedding(axis),
  });
  return { user, doc, v1 };
}

async function main() {
  const a = await makeUserWithDoc('alice', 'Payment is due within 30 days of the invoice date.', 0);
  const b = await makeUserWithDoc('bob', 'Payment is due within 45 days. Late fee is 2% per month.', 0);

  // 1. Vector search only returns the caller's chunks, even though Bob's vector is identical.
  const aHits = await vectorSearch(db, fakeEmbedding(0), { userId: a.user.id });
  assert.equal(aHits.length, 1);
  assert.equal(aHits[0].documentId, a.doc.id);
  assert.equal(aHits[0].pageNumber, 3);
  assert.ok(aHits[0].score > 0.99, `expected similarity ~1, got ${aHits[0].score}`);
  console.log('✓ vector search works and is scoped to the user');

  // 2. Keyword search works and is scoped too.
  const kw = await keywordSearch(db, 'late fee', { userId: a.user.id });
  assert.equal(kw.length, 0, 'Alice must not see Bob\'s "late fee" chunk');
  const kwBob = await keywordSearch(db, 'late fee', { userId: b.user.id });
  assert.equal(kwBob.length, 1);
  console.log('✓ keyword search works and is scoped to the user');

  // 3. A new version that is still processing must not be searchable;
  //    after the switch, only the new version is.
  const [v2] = await db
    .insert(documentVersions)
    .values({
      documentId: a.doc.id,
      userId: a.user.id,
      versionNo: 2,
      fileHash: 'h2',
      storageKey: 'k2',
      sizeBytes: 1,
      status: 'PROCESSING',
    })
    .returning();
  await db.insert(chunks).values({
    userId: a.user.id,
    documentId: a.doc.id,
    versionId: v2.id,
    pageNumber: 1,
    chunkIndex: 0,
    content: 'Payment is due within 60 days.',
    embedding: fakeEmbedding(0),
  });
  let hits = await vectorSearch(db, fakeEmbedding(0), { userId: a.user.id });
  assert.deepEqual(hits.map((h) => h.versionId), [a.v1.id], 'v2 is not current yet');

  await db.update(documents).set({ currentVersionId: v2.id }).where(eq(documents.id, a.doc.id));
  hits = await vectorSearch(db, fakeEmbedding(0), { userId: a.user.id });
  assert.deepEqual(hits.map((h) => h.versionId), [v2.id], 'only v2 after the switch');
  console.log('✓ only the current version is retrievable');

  // 4. A document marked DELETING disappears from retrieval immediately.
  await db.update(documents).set({ status: 'DELETING' }).where(eq(documents.id, a.doc.id));
  hits = await vectorSearch(db, fakeEmbedding(0), { userId: a.user.id });
  assert.equal(hits.length, 0);
  console.log('✓ documents being deleted are excluded');

  // 5. Deleting the document cascades to versions and chunks.
  await db.delete(documents).where(eq(documents.id, a.doc.id));
  const [{ n: chunkCount }] = await db
    .select({ n: count() })
    .from(chunks)
    .where(eq(chunks.documentId, a.doc.id));
  const [{ n: versionCount }] = await db
    .select({ n: count() })
    .from(documentVersions)
    .where(eq(documentVersions.documentId, a.doc.id));
  assert.equal(chunkCount, 0);
  assert.equal(versionCount, 0);
  console.log('✓ deleting a document removes its versions and chunks');

  // Clean up (cascades to everything else).
  await db.delete(users).where(eq(users.id, a.user.id));
  await db.delete(users).where(eq(users.id, b.user.id));
  console.log('\nAll smoke checks passed.');
}

main()
  .catch((err) => {
    console.error('Smoke test FAILED:', err);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
