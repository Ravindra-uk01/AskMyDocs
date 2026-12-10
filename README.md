# AskMyDocs — Chat With Your Documents

Upload your PDFs and ask questions in plain language. Every answer cites the document and page it
came from, and the app says so when the answer isn't in your documents.

> Status: Phase 2 done (accounts, document upload, indexing, versions, deletion). Chat with citations is next.
> This README will grow into the full write-up (decisions, trade-offs, risks, AI workflow).

## Run it

**Everything with Docker (one command):**

```bash
cp .env.example .env        # set OPENAI_API_KEY so uploads can be indexed
docker compose up --build
```

- Web: http://localhost:3000 (sign up, log in, dashboard)
- API health: http://localhost:3000/api/health (proxied) or http://localhost:4000/api/health (direct)

**For development (hot reload):**

```bash
docker compose up -d db                 # Postgres + pgvector only

cd backend
cp ../.env.example .env                 # set JWT_SECRET
npm install
npm run db:migrate
npm run smoke                           # checks vectors, privacy & versioning filters
npm test                                # API tests (uses an askmydocs_test database)
npm run dev                             # http://localhost:4000

cd ../frontend
npm install
npm run dev                             # http://localhost:3000
```

## Stack

| Layer | Choice |
|---|---|
| Frontend | Next.js 16, TypeScript, Tailwind CSS |
| Backend | Express 5, TypeScript, Zod |
| Database | PostgreSQL + pgvector (Drizzle ORM), Postgres full-text search |
| Embeddings | OpenAI `text-embedding-3-small` |
| Answers | Claude (Anthropic API) |
| Hosting | Vercel (web), Render (API), Supabase (Postgres + Storage) |

## Project layout

```
backend/
  src/config/        env validation
  src/db/            Drizzle schema, client, migrations runner
  src/repositories/  data access — chunk.repository.ts is the only retrieval path
  src/services/      auth, document, storage, embedding, ingestion (extract → chunk → embed)
  src/jobs/worker.ts background ingestion + file cleanup
  src/scripts/       smoke-db.ts
  drizzle/           SQL migrations
frontend/
  src/app/           routes (App Router)
  src/lib/api.ts     API client (same-origin /api, sends the auth cookie)
  src/proxy.ts       redirects for logged-in / logged-out pages
e2e/                 browser tests (Playwright) + small fixture PDFs
docker-compose.yml   db + api + web
CLAUDE.md            rules for AI coding assistants
```

## Testing

| What | Command | Covers |
|---|---|---|
| API tests | `cd backend && npm test` | auth (hashing, duplicates, tampered / forged / `alg:none` tokens, rate limits); PDF extraction, tables, headers/footers, chunking; upload validation; indexing; versioning (switch, failed update keeps the old version, retries, out-of-order completion); cross-user privacy; full deletion |
| DB smoke | `cd backend && npm run smoke` | pgvector + full-text search, per-user filtering, current-version filtering, cascade deletes |
| Browser | `python e2e/auth_flow.py` | the real UI end to end: redirects, validation errors, cookie flags, logout, invalid cookies, open-redirect protection |
| Browser | `python e2e/documents_flow.py` | upload (incl. a rejected non-PDF), indexing status, opening files, duplicates, new versions + history, another user can't see anything, delete, 15 MB upload through the proxy |

## How it works

**Accounts and sessions.** Passwords are hashed with bcrypt (cost 12). Login returns a signed JWT in an
`httpOnly`, `SameSite=Lax` cookie that JavaScript can't read. The browser only talks to the Next.js
origin, which proxies `/api/*` to Express, so the cookie is first-party. That avoids Safari's
third-party cookie blocking and removes the need for CORS. Express verifies the token on every
protected request and takes the user id only from it, never from the request.

**Uploading and indexing.** Uploads are checked by content (the file must start like a PDF, not just
be named `.pdf`), size-limited and de-duplicated by SHA-256. The file is stored, then a job is queued.
A worker inside the API process (a Postgres-backed queue, so there's no Redis to pay for) extracts text
page by page, rebuilds lines from text positions so table rows stay together (`Premium | Rs 999 | Rs 100`),
strips running headers and footers, splits each page into overlapping chunks that never cross a page
boundary, embeds them, and stores them with pgvector and a full-text index.

**Versions.** Uploading a new version never touches the current one until the new one is fully indexed.
Then, in a single transaction, the new chunks go in, the document's current version switches, and the old
version's chunks are deleted (its file is deleted right after). If the new version fails, the old one
keeps answering. Search only ever reads chunks of each document's current version.

**Deletion.** Deleting a document removes its versions, chunks, pending jobs and files. File deletions are
recorded in the same transaction as the row deletions and retried until they succeed.

_Retrieval, answering and citation checks: to be written as they land._

## Decisions & trade-offs · Not built · Risks · AI setup

_To be written._
