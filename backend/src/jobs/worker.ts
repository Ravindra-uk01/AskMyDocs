/**
 * In-process background worker: polls the jobs table and ingests uploaded versions,
 * and retries deleting files that couldn't be removed earlier.
 */
import { asc, eq, sql } from 'drizzle-orm';
import { env } from '../config/env';
import { db } from '../db/client';
import { storageCleanup, type Job } from '../db/schema';
import {
  JOB_TYPES,
  claimNextJob,
  completeJob,
  failJob,
  requeueStaleJobs,
  type IngestPayload,
} from '../repositories/job.repository';
import { safeErrorMessage } from '../utils/text';
import { IngestionError } from '../services/ingestion/errors';
import { ingestVersion, markVersionFailed } from '../services/ingestion/ingestion.service';
import { getStorage } from '../services/storage/storage.service';

const log = (...args: unknown[]) => env.NODE_ENV !== 'test' && console.log('[worker]', ...args);

/** Runs one job if there is one. Returns false when the queue is empty. Exported for tests. */
export async function processNextJob(): Promise<boolean> {
  const job = await claimNextJob(db);
  if (!job) return false;
  await runJob(job);
  return true;
}

async function runJob(job: Job) {
  if (job.type !== JOB_TYPES.INGEST_VERSION) {
    await failJob(db, { ...job, attempts: job.maxAttempts }, `Unknown job type: ${job.type}`);
    return;
  }
  const { versionId } = job.payload as IngestPayload;
  try {
    const outcome = await ingestVersion(versionId);
    await completeJob(db, job.id);
    log(`version ${versionId}: ${outcome}`);
  } catch (err) {
    // Driver errors embed the SQL and its parameters (document text); keep only a short, clean message.
    const message = safeErrorMessage(err);
    if (err instanceof IngestionError) {
      // The document itself is the problem: retrying won't help.
      await markVersionFailed(versionId, message);
      await completeJob(db, job.id);
      log(`version ${versionId}: failed (${message})`);
      return;
    }
    const willRetry = await failJob(db, job, message);
    if (!willRetry) {
      await markVersionFailed(versionId, `Indexing failed after several attempts: ${message}`);
    } else {
      // Keep it visible as still in progress; the job runs again after a backoff.
      log(`version ${versionId}: attempt ${job.attempts} failed, will retry (${message})`);
    }
    if (!willRetry) console.error(`[worker] version ${versionId} failed permanently:`, message);
  }
}

/** Re-queues jobs stuck RUNNING; gives up on (and reports to the user) those out of attempts. Exported for tests. */
export async function recoverStaleJobs() {
  const given_up = await requeueStaleJobs(db);
  for (const job of given_up) {
    if (job.type !== JOB_TYPES.INGEST_VERSION) continue;
    const { versionId } = job.payload as IngestPayload;
    await markVersionFailed(versionId, 'Indexing failed: the server stopped while processing this file several times.');
    console.error(`[worker] version ${versionId} given up after ${job.attempts} attempts`);
  }
}

/** Retries deleting stored files (old versions, deleted documents). Exported for tests. */
export async function processStorageCleanup(limit = 20) {
  const rows = await db.select().from(storageCleanup).orderBy(asc(storageCleanup.createdAt)).limit(limit);
  for (const row of rows) {
    try {
      await getStorage().delete(row.storageKey);
      await db.delete(storageCleanup).where(eq(storageCleanup.id, row.id));
    } catch (err) {
      await db
        .update(storageCleanup)
        .set({ attempts: sql`${storageCleanup.attempts} + 1`, lastError: safeErrorMessage(err, 500) })
        .where(eq(storageCleanup.id, row.id));
    }
  }
}

let timer: NodeJS.Timeout | null = null;
let running = false;
let stopping = false;

export function startWorker() {
  if (timer || !env.WORKER_ENABLED) return;
  stopping = false;
  log(`started (poll every ${env.WORKER_POLL_MS}ms)`);

  const tick = async () => {
    if (running || stopping) return;
    running = true;
    try {
      await recoverStaleJobs();
      // Drain the queue, then clean up files.
      while (!stopping && (await processNextJob())) {
        /* keep going */
      }
      await processStorageCleanup();
    } catch (err) {
      console.error('[worker] tick failed:', err);
    } finally {
      running = false;
    }
  };

  void tick();
  timer = setInterval(() => void tick(), env.WORKER_POLL_MS);
}

export async function stopWorker() {
  stopping = true;
  if (timer) clearInterval(timer);
  timer = null;
  while (running) await new Promise((r) => setTimeout(r, 50));
}
