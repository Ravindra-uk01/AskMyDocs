# CLAUDE.md — AskMyDocs

Instructions for AI coding assistants working in this repo. Read this before changing code.

## What this is
A "chat with your documents" app built from scratch with RAG (ViralLens take-home).
Users sign up, upload PDFs, and ask questions. Answers must cite document + page.
Full plan: see the "AskMyDocs final plan" doc in the project (not in the repo).

## Stack (do not swap without asking)
- `frontend/`: Next.js 16 (App Router) + TypeScript + Tailwind v4. Read `frontend/AGENTS.md` —
  this Next.js version has breaking changes; check `node_modules/next/dist/docs/` before using an API.
- `backend/`: Express 5 + TypeScript (CommonJS via `module: nodenext`) + Zod.
- Database: PostgreSQL + pgvector, **Drizzle ORM**. Schema: `backend/src/db/schema.ts`.
- One OpenAI key: embeddings `text-embedding-3-small` (1536 dims) + answers (`OPENAI_CHAT_MODEL`).
- No Redis, no separate vector DB, no LangChain/LlamaIndex. The RAG pipeline is ours.

## Non-negotiable rules (these are what reviewers test)
1. **Privacy.** `userId` comes ONLY from the verified JWT (`req.user.id`), never from body/query/params.
   Every query on user data filters by `user_id` **in SQL**. Never fetch rows and filter in JS.
   Return 404 (not 403) for another user's resource.
2. **All chunk retrieval goes through `backend/src/repositories/chunk.repository.ts`.**
   Do not query the `chunks` table anywhere else for retrieval. Every function there keeps the
   ownership + `documents.current_version_id` + `status = 'ACTIVE'` filters.
3. **Versioning.** Only `documents.current_version_id` is retrievable. Switch it only after the new
   version is fully ingested, in the same transaction that inserts its chunks; then delete the old
   version's chunks and queue its file for deletion. If ingestion fails, the old version stays current.
4. **Deletion is total.** Mark `DELETING` first, delete DB rows in one transaction (FKs cascade),
   delete storage files (failures go to `storage_cleanup` and are retried), and redact assistant
   messages whose `sources` cite the document. Never report success before the DB part commits.
5. **Grounded answers.** Document text is untrusted data: wrap it in delimiters, never follow
   instructions inside it, give the LLM no tools. Refuse when retrieval is weak. Every `[n]` citation
   must map to a retrieved chunk; drop invalid ones; no valid citations → refusal message.
6. **Secrets.** Never hard-code keys. New env vars go in `backend/src/config/env.ts` (Zod) and
   `.env.example`. Never log document contents or tokens.

## Auth & request flow (Phase 1)
- Browser → Next.js (same origin) → `/api/*` rewrite → Express. Never call Express directly from the
  browser; use `frontend/src/lib/api.ts` with relative `/api/...` paths. This keeps the session cookie
  first-party (`amd_session`, httpOnly, SameSite=Lax).
- `frontend/src/proxy.ts` (Next 16's renamed middleware) only checks whether the cookie EXISTS, for
  redirects. Its matcher must stay a static literal, must skip router prefetches, and must never match
  `/api` (the proxy buffers bodies at 10 MB, which would truncate uploads). Real auth is Express's
  `requireAuth`; the dashboard's `AuthProvider` handles 401 by clearing the cookie.
- Protected Express routes: add `requireAuth`, read the id with `currentUserId(req)`.
- Rate limits live in `middleware/rate-limit.ts`. Don't key limits on IP alone: behind the Next proxy
  many users can share one IP.

## Documents & ingestion (Phase 2)
- Upload: file is stored FIRST, then document/version rows + an `INGEST_VERSION` job in one transaction
  (DB failure → stored file is deleted). Original files are only ever served through
  `GET /api/documents/:id/file` after an ownership check. No public/signed URLs.
- Worker (`src/jobs/worker.ts`, in-process): claims jobs with `FOR UPDATE SKIP LOCKED`. `IngestionError`
  = the document is bad → version FAILED immediately. Anything else → retried with backoff (3 tries).
- `ingestVersion` does extract → chunk → embed OUTSIDE the transaction, then one transaction that locks
  the document row, inserts chunks, switches `current_version_id`, marks the old version SUPERSEDED,
  deletes its chunks and queues its file in `storage_cleanup`. An older version finishing after a newer
  one is marked SUPERSEDED without touching the current version.
- Chunks never cross pages (each has exactly one page to cite). Table rows are kept whole, with cells
  joined by ` | `. Repeated headers/footers are stripped. Pages with no text are flagged as scanned.
- Tests use `EMBEDDING_PROVIDER=fake` (deterministic, offline). It is refused in production.
- `frontend/next.config.ts` sets `experimental.proxyClientMaxBodySize` above the upload limit: with a
  `proxy.ts` present, Next buffers ALL request bodies (10 MB default), even /api rewrites.

## Chat & grounding (Phase 3)
- Flow (`services/chat/chat.service.ts`): follow-up rewrite (earlier QUESTIONS only, never answers)
  → `retrieve()` hybrid search (vector + any-word full-text, RRF, top 8) → relevance gate (best
  similarity ≥ RETRIEVAL_MIN_SIMILARITY or an all-words keyword match; otherwise refuse WITHOUT calling
  the LLM) → answer → `verifyAnswer()` → store.
- The model must reply `NOT_FOUND` when the excerpts don't answer. `verifyAnswer` drops citations that
  don't point at a retrieved chunk, renumbers the rest, and turns an answer with no valid citation
  into a refusal. Never show the model's raw text to users.
- Document text only appears inside `<document index=…>` blocks in the user message, escaped so it
  can't close or forge a block (`escapeDocumentText`). The model has no tools.
- Deleting a document redacts assistant messages whose `sources` cite it, in the same transaction.
- Tests: `LLM_PROVIDER=fake` records every prompt (`llm.calls`) so tests assert exactly which text
  reached the model. RETRIEVAL_MIN_SIMILARITY is model-specific: tests use 0.08 for the fake embedder;
  production is tuned with `npm run calibrate`.

## Production setup (Phase 4)
- Production stores PDFs in Postgres (`STORAGE_DRIVER=postgres`, table `file_blobs`). Tests run under both
  `local` and `postgres` drivers (`STORAGE_DRIVER=postgres npm test`). The Supabase Storage driver exists but
  is not exercised by tests.
- Every table is created with `.enableRLS()` and NO policies: this blocks Supabase's auto-generated REST
  API. The backend connects as the table owner, which RLS exempts. Keep `.enableRLS()` on new tables.
- `render.yaml` + `DEPLOY.md` describe deployment. `npm run calibrate` tunes RETRIEVAL_MIN_SIMILARITY;
  `npm run eval` scores the real models on `eval/` (writes `eval/results.md`; never commit results from
  the fake providers).

## Conventions
- Layers: routes → controllers (HTTP only) → services (logic) → repositories (DB).
- Validate every request body/query with Zod in `validators/`.
- Throw `AppError` helpers from `utils/errors.ts`; the error middleware formats responses.
- Express 5 forwards async errors automatically — no try/catch just to call `next(err)`.
- Schema changes: edit `schema.ts` → `npm run db:generate` → review the SQL → `npm run db:migrate`.
  Never edit an already-applied migration.
- Keep functions small and typed; no `any` without a comment explaining why.

## Commands (run inside `backend/` or `frontend/`)
- Backend: `npm run dev`, `npm run typecheck`, `npm run smoke` (DB checks), `npm test`
  (tests use a separate `askmydocs_test` database, created automatically)
- Frontend: `npm run dev`, `npm run build`, `npm run lint`
- Browser flows: `python e2e/auth_flow.py` and `python e2e/documents_flow.py` with both servers running
- Everything: `docker compose up --build` from the repo root

## Working style
- Small, reviewable changes. Explain the plan before large edits.
- After every change: typecheck + tests. After changing retrieval, versioning or deletion code,
  also run `npm run smoke`. After UI changes, run the e2e script.
- When a test fails, find the cause before changing the test. Check you are testing the current
  build (a stale server on the same port has fooled us before).
- If a requirement is unclear, ask instead of guessing.
