import { sql, type SQL } from 'drizzle-orm';
import {
  type AnyPgColumn,
  boolean,
  customType,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  vector,
} from 'drizzle-orm/pg-core';

/**
 * Embedding size must match the embedding model.
 * text-embedding-3-small -> 1536. Changing this requires a new migration
 * and re-embedding every document.
 */
export const EMBEDDING_DIMENSIONS = 1536;

/** Postgres full-text search vector. Drizzle has no built-in type for it. */
const tsvector = customType<{ data: string }>({
  dataType() {
    return 'tsvector';
  },
});

/** Raw bytes (used to store original PDFs in Postgres). */
const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType() {
    return 'bytea';
  },
});

const timestamps = {
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
};

// Row-level security is ENABLED on every table with NO policies. On Supabase this blocks its
// auto-generated REST API (anon/authenticated roles) from reading anything. Our backend connects
// as the tables' owner, which is exempt, and enforces per-user access itself in SQL.

// ---------- Enums ----------

export const documentStatus = pgEnum('document_status', ['ACTIVE', 'DELETING']);
// SUPERSEDED: was READY, replaced by a newer version; its chunks and file are deleted.
export const versionStatus = pgEnum('version_status', ['QUEUED', 'PROCESSING', 'READY', 'FAILED', 'SUPERSEDED']);
export const jobStatus = pgEnum('job_status', ['QUEUED', 'RUNNING', 'DONE', 'FAILED']);
export const messageRole = pgEnum('message_role', ['USER', 'ASSISTANT']);

// ---------- Users ----------

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(), // always stored lower-cased
  passwordHash: text('password_hash').notNull(),
  ...timestamps,
}).enableRLS();

// ---------- Documents & versions ----------

export const documents = pgTable(
  'documents',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    mimeType: text('mime_type').notNull(),
    status: documentStatus('status').notNull().default('ACTIVE'),
    /** The ONLY version whose chunks may be retrieved. Null until v1 finishes ingesting. */
    currentVersionId: uuid('current_version_id').references((): AnyPgColumn => documentVersions.id, {
      onDelete: 'set null',
    }),
    ...timestamps,
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('documents_user_id_idx').on(t.userId)],
).enableRLS();

export const documentVersions = pgTable(
  'document_versions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    documentId: uuid('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    versionNo: integer('version_no').notNull(),
    fileHash: text('file_hash').notNull(), // sha256, used to reject identical re-uploads
    /** The uploaded file's name. Becomes the document's title when this version becomes current. */
    fileName: text('file_name'),
    storageKey: text('storage_key').notNull(), // userId/documentId/versionId.pdf
    sizeBytes: integer('size_bytes').notNull(),
    pageCount: integer('page_count'),
    status: versionStatus('status').notNull().default('QUEUED'),
    error: text('error'),
    ...timestamps,
    processedAt: timestamp('processed_at', { withTimezone: true }),
  },
  (t) => [
    index('document_versions_document_id_idx').on(t.documentId),
    uniqueIndex('document_versions_doc_version_uq').on(t.documentId, t.versionNo),
  ],
).enableRLS();

// ---------- Chunks (the RAG index) ----------

export const chunks = pgTable(
  'chunks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // user_id and document_id are copied here on purpose so every retrieval
    // query can filter on ownership without extra joins.
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    documentId: uuid('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    versionId: uuid('version_id')
      .notNull()
      .references(() => documentVersions.id, { onDelete: 'cascade' }),
    pageNumber: integer('page_number').notNull(),
    chunkIndex: integer('chunk_index').notNull(),
    content: text('content').notNull(),
    embedding: vector('embedding', { dimensions: EMBEDDING_DIMENSIONS }).notNull(),
    tsv: tsvector('tsv')
      .notNull()
      .generatedAlwaysAs((): SQL => sql`to_tsvector('english', ${chunks.content})`),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    ...timestamps,
  },
  (t) => [
    index('chunks_user_id_idx').on(t.userId),
    index('chunks_version_id_idx').on(t.versionId),
    index('chunks_document_id_idx').on(t.documentId),
    index('chunks_embedding_hnsw_idx').using('hnsw', t.embedding.op('vector_cosine_ops')),
    index('chunks_tsv_gin_idx').using('gin', t.tsv),
  ],
).enableRLS();

// ---------- Background jobs (Postgres-backed queue, no Redis) ----------

export const jobs = pgTable(
  'jobs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    type: text('type').notNull(), // e.g. 'INGEST_VERSION'
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    status: jobStatus('status').notNull().default('QUEUED'),
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(3),
    lastError: text('last_error'),
    runAfter: timestamp('run_after', { withTimezone: true }).notNull().defaultNow(),
    lockedAt: timestamp('locked_at', { withTimezone: true }),
    ...timestamps,
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('jobs_status_run_after_idx').on(t.status, t.runAfter)],
).enableRLS();

// ---------- Chat ----------

export type MessageSource = {
  n: number; // the [n] marker used in the answer
  documentId: string;
  versionId: string;
  documentTitle: string;
  pageNumber: number;
  chunkId: string;
  quote: string;
};

export const conversations = pgTable(
  'conversations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    title: text('title').notNull().default('New conversation'),
    ...timestamps,
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('conversations_user_id_idx').on(t.userId)],
).enableRLS();

export const messages = pgTable(
  'messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: messageRole('role').notNull(),
    content: text('content').notNull(),
    sources: jsonb('sources').$type<MessageSource[]>().notNull().default([]),
    /** True when a cited document was deleted and the answer was scrubbed. */
    redacted: boolean('redacted').notNull().default(false),
    ...timestamps,
  },
  (t) => [
    index('messages_conversation_id_idx').on(t.conversationId),
    // Lets deletion find answers that cited a document: sources @> '[{"documentId":"..."}]'
    index('messages_sources_gin_idx').using('gin', t.sources),
  ],
).enableRLS();

// ---------- Storage files still to delete (retried by the worker) ----------

export const storageCleanup = pgTable('storage_cleanup', {
  id: uuid('id').primaryKey().defaultRandom(),
  storageKey: text('storage_key').notNull(),
  attempts: integer('attempts').notNull().default(0),
  lastError: text('last_error'),
  ...timestamps,
}).enableRLS();

// ---------- Original files, when STORAGE_DRIVER=postgres ----------
// Keeps the whole app in one database: no separate storage service to configure or secure,
// and file deletion is a plain DELETE. Trade-off: database size (fine for a demo; see README).

export const fileBlobs = pgTable('file_blobs', {
  key: text('key').primaryKey(), // same storage key format as the other drivers
  data: bytea('data').notNull(),
  sizeBytes: integer('size_bytes').notNull(),
  ...timestamps,
}).enableRLS();

export type User = typeof users.$inferSelect;
export type Document = typeof documents.$inferSelect;
export type DocumentVersion = typeof documentVersions.$inferSelect;
export type Chunk = typeof chunks.$inferSelect;
export type Job = typeof jobs.$inferSelect;
export type Conversation = typeof conversations.$inferSelect;
export type Message = typeof messages.$inferSelect;
