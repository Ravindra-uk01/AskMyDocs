import { createApp } from './app';
import { env } from './config/env';
import { pool } from './db/client';
import { startWorker, stopWorker } from './jobs/worker';

const app = createApp();

const server = app.listen(env.PORT, () => {
  console.log(`API listening on http://localhost:${env.PORT}`);
  if (env.EMBEDDING_PROVIDER === 'openai' && !env.OPENAI_API_KEY) {
    console.warn('⚠ OPENAI_API_KEY is not set: uploads will be stored but cannot be indexed.');
  }
  startWorker(); // ingestion runs in the same process (no separate worker to pay for)
});

async function shutdown(signal: string) {
  console.log(`${signal} received, shutting down`);
  server.close();
  await stopWorker(); // let the current job finish its step
  await pool.end();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

// A rejected promise nobody awaited is logged instead of silently killing a healthy API.
// A truly uncaught exception leaves the process in an unknown state: log it and exit so the host restarts it.
process.on('unhandledRejection', (reason) => {
  console.error('[unhandledRejection]', reason);
});
process.on('uncaughtException', (err) => {
  console.error('[uncaughtException]', err);
  process.exit(1);
});
