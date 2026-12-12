/**
 * A small Postgres-backed job queue (no Redis).
 * `FOR UPDATE SKIP LOCKED` lets several workers poll safely: each job is claimed by exactly one.
 */
import { and, eq, inArray, lt, sql } from 'drizzle-orm';
import { env } from '../config/env';
import type { DB, Tx } from '../db/client';
import { jobs, type Job } from '../db/schema';
import { safeErrorMessage } from '../utils/text';

export const JOB_TYPES = { INGEST_VERSION: 'INGEST_VERSION' } as const;
export type IngestPayload = { versionId: string };

/** A RUNNING job not finished after this long is assumed dead (crash, Render sleep). */
const staleAfterMs = () => env.STALE_JOB_MINUTES * 60 * 1000;

export async function enqueueJob(db: DB | Tx, type: string, payload: Record<string, unknown>) {
  const [job] = await db.insert(jobs).values({ type, payload }).returning({ id: jobs.id });
  return job.id;
}

/** Atomically claims the oldest runnable job, or returns null. */
export async function claimNextJob(db: DB): Promise<Job | null> {
  const result = await db.execute<Record<string, unknown>>(sql`
    UPDATE ${jobs}
    SET status = 'RUNNING', attempts = attempts + 1, locked_at = now(), updated_at = now()
    WHERE id = (
      SELECT id FROM ${jobs}
      WHERE status = 'QUEUED' AND run_after <= now()
      ORDER BY created_at
      FOR UPDATE SKIP LOCKED
      LIMIT 1
    )
    RETURNING id`);
  const id = result.rows[0]?.id as string | undefined;
  if (!id) return null;
  const [job] = await db.select().from(jobs).where(eq(jobs.id, id));
  return job ?? null;
}

export async function completeJob(db: DB, id: string) {
  await db.update(jobs).set({ status: 'DONE', lockedAt: null, updatedAt: new Date() }).where(eq(jobs.id, id));
}

/** Re-queues with exponential backoff, or marks FAILED when out of attempts. Returns true if it will retry. */
export async function failJob(db: DB, job: Job, error: string): Promise<boolean> {
  const retry = job.attempts < job.maxAttempts;
  const delayMs = 5_000 * 2 ** (job.attempts - 1); // 5s, 10s, 20s...
  await db
    .update(jobs)
    .set({
      status: retry ? 'QUEUED' : 'FAILED',
      lastError: safeErrorMessage(error, 500), // never NUL/control characters: a bad value here would wedge the job
      runAfter: retry ? new Date(Date.now() + delayMs) : job.runAfter,
      lockedAt: null,
      updatedAt: new Date(),
    })
    .where(eq(jobs.id, job.id));
  return retry;
}

/**
 * Recovers jobs left RUNNING by a crash or restart. A job that has already used all its attempts is
 * marked FAILED (so a document that kills the process cannot be retried, and paid for, forever);
 * the others go back to the queue. Returns the jobs that were given up on.
 */
export async function requeueStaleJobs(db: DB): Promise<Job[]> {
  const stale = and(eq(jobs.status, 'RUNNING'), lt(jobs.lockedAt, new Date(Date.now() - staleAfterMs())));
  const exhausted = await db
    .update(jobs)
    .set({ status: 'FAILED', lastError: 'Stopped responding too many times', lockedAt: null, updatedAt: new Date() })
    .where(and(stale, sql`${jobs.attempts} >= ${jobs.maxAttempts}`))
    .returning();
  await db.update(jobs).set({ status: 'QUEUED', lockedAt: null, updatedAt: new Date() }).where(stale);
  return exhausted;
}

/** Cancels pending ingestion jobs for these versions (used when a document is deleted). */
export async function cancelIngestJobs(tx: Tx, versionIds: string[]) {
  if (!versionIds.length) return;
  await tx
    .update(jobs)
    .set({ status: 'DONE', lastError: 'cancelled: document deleted', updatedAt: new Date() })
    .where(
      and(
        eq(jobs.type, JOB_TYPES.INGEST_VERSION),
        inArray(jobs.status, ['QUEUED', 'RUNNING']),
        inArray(sql`${jobs.payload}->>'versionId'`, versionIds),
      ),
    );
}
