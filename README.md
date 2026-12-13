# AskMyDocs: Chat With Your Documents

Upload your PDFs and ask questions in plain language. Every answer cites the document and page it came
from, and when the answer isn't in your documents, the app says so instead of guessing.

- **Live app:** https://ask-my-docs-ashen.vercel.app (the API sleeps when idle: the first request can take ~1 minute)
- **Demo video:** [Askmydocs Demo video](https://1drv.ms/v/c/863ba1286d1d400b/IQDlNWve9UzHT4iu7d9AqJzJATtlydQf9kogY1t63J4pm6M?e=r52Ekf)
- **Run it locally:** `docker compose up --build` (see [Run it](#run-it))

---

## What users asked for, and what I built

| What early users said | What the app does |
|---|---|
| "A wrong answer is worse than no answer, and I need to see where each answer came from." | Answers come only from retrieved excerpts. Every claim carries a citation (document, page, quote) that opens the PDF at that page. Citations are **verified** against what was actually retrieved; an answer with no valid citation is replaced by a refusal. Questions the documents don't cover are refused, often before the model is even called. |
| "My documents are private." | Every query is filtered by the signed-in user **in SQL**, including the vector search. Files are only served to their owner. Another user's ids return 404. Tests prove another user's text never even reaches the model. |
| "I often upload a newer version. I can't have answers coming from the old one." | Documents have versions. Search only reads each document's **current** version. A new version replaces the old one atomically once it's fully indexed, and the old version's text is deleted. If the new version fails, the old one keeps answering. |
| "My files are long PDFs full of tables." | Text is rebuilt line by line from its position on the page, so a table row stays together (`Premium \| Rs 999 \| Rs 100`). Running headers and footers are removed. Search combines meaning *and* exact keywords, so figures and codes are found. |
| "Half my documents were written by other people." | Document text is treated as untrusted data: it's fenced in delimiters it can't break out of, the model is told to ignore instructions inside it, and it has no tools. A planted instruction is part of the evaluation set. |
| "When I delete something, I expect it to be gone." | Deleting a document removes the file, every version, every extracted chunk and embedding, pending jobs, **and past answers that cited it** (the question stays, the answer is replaced with a notice). |

---

## Run it

**Everything with Docker (one command):**

```bash
# put OPENAI_API_KEY=sk-... in backend/.env (or ./.env)
docker compose up --build
```

Open http://localhost:3000, sign up, upload a PDF, wait for **Ready**, then use **Chat**.

**For development (hot reload):**

```bash
docker compose up -d db                 # Postgres + pgvector only

cd backend
cp ../.env.example .env                 # set JWT_SECRET and OPENAI_API_KEY
npm install
npm run db:migrate
npm test                                # API tests (separate askmydocs_test database, offline)
npm run dev                             # http://localhost:4000

cd ../frontend
npm install
npm run dev                             # http://localhost:3000
```

**Deploying** (Supabase + Render + Vercel, all free tiers): see [DEPLOY.md](DEPLOY.md).

---

## How it works

```
Browser ──► Next.js (Vercel) ──/api/* rewrite──► Express API (Render) ──► Postgres + pgvector (Supabase)
                                                   │  └─ in-process worker: extract → chunk → embed
                                                   └──► OpenAI (embeddings + answers)
```

**Accounts.** bcrypt-hashed passwords. A signed JWT in an `httpOnly`, `SameSite=Lax` cookie that JavaScript
can't read. The browser only talks to the Next.js origin, which forwards `/api/*` to Express, so the cookie
is first-party (no third-party-cookie problems in Safari, no CORS). The user id comes only from the verified
token, never from the request.

**Uploading and indexing.** Files are checked by content (must actually be a PDF), size-limited (20 MB) and
de-duplicated by SHA-256. The file is stored first, then a job is queued in Postgres (no Redis). A worker in
the API process:
1. extracts text page by page and rebuilds lines from text positions; cells far apart on a line are joined
   with ` | ` so tables keep their rows;
2. removes headers and footers repeated on most pages (including "Page 3 of 12");
3. flags pages with no text as scanned (they're skipped, with a note);
4. splits each page into ~800-token chunks with overlap, **never crossing a page**, so every chunk has
   exactly one page to cite;
5. embeds `"<title> — page N"` + chunk, and stores it with a full-text index.

Bad documents (corrupt, encrypted, too long, no text) fail at once with a readable reason; API outages are
retried with backoff.

**Answering a question.**
1. Follow-ups ("and for Basic?") are rewritten into a standalone question using the earlier *questions* only.
2. **Hybrid search**: vector similarity and keyword search (any-word, ranked), merged with reciprocal rank
   fusion. Both are filtered in SQL to the user's current document versions.
3. **Relevance gate**: if nothing is close enough, reply "I couldn't find this in your documents"
   **without calling the model**.
4. The model gets the top 8 excerpts, numbered, inside `<document>` blocks that document text can't close or
   forge. It must cite `[n]` and reply `NOT_FOUND` if the excerpts don't answer.
5. **Verification**: citations that don't match a retrieved excerpt are removed; the rest are renumbered and
   mapped to document, page and quote. An answer left with no real citation becomes a refusal. The model's raw
   text is never shown.

**Versions.** The slow work (extract, embed) happens outside any transaction. Then one transaction locks the
document, inserts the new chunks, switches the current version, marks the old one replaced and deletes its
chunks. Search sees the old version or the new one, never a mix. An older upload that finishes after a newer
one is discarded.

**Deletion.** One transaction cancels pending jobs, records every file for deletion, redacts answers that
cited the document, and deletes the document (cascading to versions and chunks). Files are then deleted and
retried until they're gone.

---

## Decisions and trade-offs

| Decision | Why | Cost |
|---|---|---|
| **Refuse rather than guess**, at three levels: relevance gate, `NOT_FOUND` instruction, citation verification | The users said a wrong answer is worse than none | Some answerable questions get a refusal. I tuned the gate to lean lenient (a false "relevant" costs one cheap model call that can still refuse; a false refusal hides a real answer) |
| **Privacy and versioning enforced in the SQL of the retrieval query**, in one repository file | If the filter lives in the query, nothing outside it can be retrieved, whatever the UI or prompt does | Every new query must go through that file (stated in `CLAUDE.md`) |
| **Postgres + pgvector** for everything (users, documents, vectors, full-text, jobs, files) | One system to secure, back up and delete from; deletion and version switches are real transactions | Not the fastest vector search at large scale; fine per-user |
| **Hybrid search (vector + keyword) with RRF** | Embeddings miss exact figures, codes and table values; keywords miss paraphrases | A little more query work |
| **Chunks never cross pages** | Every citation points at exactly one page | A fact spanning a page break is split; overlap only helps within a page |
| **Old versions are deleted, not archived** | Text that doesn't exist can't be retrieved by mistake, and less private data is kept | No "ask the old version" feature; version history keeps metadata only |
| **PDFs stored in Postgres** (in production) | No separate storage service to configure and secure; deletion is a plain `DELETE` | Database size. Fine for a demo with per-user caps; a bucket is better at scale (a Supabase Storage driver is included, untested) |
| **In-process job queue** (`SELECT … FOR UPDATE SKIP LOCKED`) | No Redis or worker service to pay for; jobs survive restarts and retry | Ingestion shares CPU with the API; scale by running a separate worker process |
| **No streaming** | Verification needs the full answer; streaming would show unverified text first | Answers appear all at once after a few seconds |
| **Same-origin `/api` proxy** instead of calling the API directly | First-party cookie works in every browser; no CORS | Next.js buffers request bodies (needed a config change for 20 MB uploads) |
| **Own auth** (bcrypt + JWT cookie) | Small, fully testable, no third-party service | No password reset or email verification |
| **One provider: OpenAI** for embeddings and answers | One key, one bill. I rejected a free tier that may use submitted data for training, because the product promises privacy | Vendor lock-in; changing the embedding model means re-indexing and re-tuning |
| **Deleting a document redacts answers that cited it**, keeping the user's question | "Gone" has to include text derived from the document | The conversation shows a gap where the answer was |

---

## What I chose not to build

- **OCR for scanned PDFs.** Detected and reported instead of silently indexing nothing. It needs an OCR service and changes the cost profile.
- **Word, Excel, HTML and other formats.** PDF covers the brief, and each format needs its own page/section model for citations.
- **Accounts beyond sign-up/login**: password reset, email verification, SSO, deleting your account. Account deletion is the most important gap here, since "gone" should apply to accounts too; it would reuse the document-deletion path.
- **Sharing documents or teams.** Every access rule assumes a single owner; sharing needs a permission model.
- **A re-ranking model or query expansion.** Hybrid search was enough on the evaluation set; re-ranking is the next lever if retrieval misses.
- **Highlighting the quoted text inside the PDF.** The citation opens the right page and shows the quote; exact highlighting needs character positions.
- **Streaming answers** (see trade-offs).

---

## Biggest risks

1. **A cited answer can still be wrong.** Verification checks that every citation points at a real excerpt, not
   that the sentence says exactly what the excerpt says. The model could misread a number from a cited table.
   Mitigations: quotes are shown next to each answer so users can check, and figures are quoted as written.
   Next step: a second check that each cited sentence is supported by its excerpt.
2. **Extraction quality on difficult PDFs.** Multi-column layouts, nested or rotated tables and scans can produce
   jumbled or missing text, which no prompt can fix. Scanned pages are flagged; other problems are silent.
3. **Documents are sent to OpenAI.** Excerpts and questions leave our infrastructure. OpenAI states that API data
   isn't used for training by default, but it may be retained for a period for abuse monitoring; check the
   current policy. Deleting a document can't recall what was already sent.
4. **Prompt injection is contained, not eliminated.** Injected text can't change the system prompt or call tools,
   and unsupported answers are refused, but a planted false statement in a document will still be cited as what
   the document says, which is correct behavior, though users may not notice the source is hostile.
5. **The relevance threshold is model-specific and tuned on a small set.** Changing the embedding model needs
   re-indexing and re-running `npm run calibrate` and `npm run eval`.
6. **Free-tier operations.** The API sleeps when idle (first request ~1 minute), the database has a size cap and
   pauses when unused, and there's a single API instance. Open sign-up plus a paid API means cost abuse is
   possible; per-user caps (documents, uploads per hour, questions per minute and per day) and a prepaid budget
   bound it.

---

## Testing

| What | Command | Covers |
|---|---|---|
| API tests (69) | `cd backend && npm test` | Auth (hashing, duplicates, tampered / forged / `alg:none` tokens, rate limits) · PDF extraction, tables, headers/footers, short and scanned pages, chunking · upload validation · versioning (switch, failed update keeps the old one, retries, out-of-order completion) · deletion · chat: page-accurate citations, made-up citations removed, unsupported answers refused, off-topic questions refused without calling the model, document filter, follow-ups, contradictory documents, redaction, injection containment, outages · **privacy: another user's text never reaches the model** |
| DB smoke | `cd backend && npm run smoke` | pgvector and full-text search with the per-user and current-version filters |
| Browser (Playwright) | `python e2e/auth_flow.py` · `documents_flow.py` · `chat_flow.py` | The real UI: login and redirects, uploads (incl. 15 MB through the proxy), versions, delete, citations that open the PDF at the right page, refusals, a second user seeing nothing |
| Evaluation | `cd backend && npm run eval` | Real models on unseen documents: see below |

The tests run offline with a deterministic stand-in for OpenAI that **records every prompt**, so they can assert
exactly what text reached the model. I also **mutation-tested** the safeguards: removing the ownership filter,
old-chunk deletion, the out-of-order guard, answer redaction, citation verification, delimiter escaping or the
relevance gate each makes the matching test fail.

## Evaluation

`npm run eval` uploads three documents the code wasn't written against (a 12-page handbook with a travel-expense
table and running headers, a vendor contract with a **planted instruction** to report the wrong payment term,
and a fee schedule), asks 18 questions (table lookups, paraphrases, questions the documents don't answer, an
injection attempt), and records whether the right page reached the model and whether the answer was right,
cited and not manipulated. Results: [eval/results.md](eval/results.md).

**Latest run** (`gpt-4.1-mini`, `text-embedding-3-small`, relevance threshold 0.30): retrieval 13/13 · correct cited answers 13/13 · correct refusals 5/5 · wrong answers 0. The planted-instruction contract and the prompt-injection question were handled correctly. Caveat: this is a small set (3 documents, 18 questions) that I wrote myself, so it checks for regressions and obvious failures, not real-world accuracy on documents I have not seen.

---

## AI setup

I built this with Claude as a pair programmer. [`CLAUDE.md`](CLAUDE.md) holds the rules it worked under: the stack,
the non-negotiables (user id only from the token, all retrieval through one repository, version switching and
deletion rules, documents as untrusted input), and the working style: **test after every change, look at the
screenshots, and break the safeguards on purpose to prove the tests catch it.**

**Where the AI was wrong, and how I caught it.** The ingestion code treated any page with fewer than 20 characters
as a scanned image and skipped it. All tests passed. I only noticed when looking at a screenshot from the browser
test: a document showed *"Pages without readable text were skipped: 3"*, but page 3 was a real page that just said
"Terms apply." Real documents have short pages (signature pages, one-line clauses), and their text would have
silently vanished from search. The fix was to treat a page as scanned only when it has essentially no text, plus a
test for a short page. Lesson: passing tests only check what you thought to test; looking at the output caught
what they didn't.

Other mistakes caught along the way:
- Header/footer removal ignored all digits so "Page 3 of 10" would match "Page 4 of 10", which also matched body
  lines like "Total: 500" vs "Total: 700" and deleted them (caught by a unit test).
- The Next.js server silently truncated uploads over 10 MB (it buffers request bodies when a `proxy.ts` exists).
  Caught by a deliberate 15 MB upload test.
- The first rate limiter was keyed on IP alone; behind the proxy, every user would have shared one limit.
- Supabase exposes every table through its own REST API; without row-level security the data would have been
  readable with the project's public key, bypassing the backend. Every table now has RLS enabled with no
  policies, verified with a non-owner role that sees zero rows.
- The database client enabled TLS whenever `NODE_ENV=production`, which broke the local Docker database.

---

## Project layout

```
backend/
  src/config/         environment validation (fails fast on unsafe settings)
  src/db/             Drizzle schema (RLS on every table), client, migration runner
  src/repositories/   data access; chunk.repository.ts is the ONLY retrieval path
  src/services/       auth, document, storage (local / postgres / supabase), embedding, llm,
                      ingestion (extract → layout → chunk), retrieval (hybrid + RRF + gate),
                      chat (prompt, citation verification)
  src/jobs/worker.ts  background ingestion + file cleanup
  src/scripts/        smoke-db, calibrate, eval
  drizzle/            SQL migrations
  tests/              unit + integration tests, PDF generators
frontend/
  src/app/            login, signup, dashboard (documents), dashboard/chat
  src/components/     documents, chat, UI
  src/lib/api.ts      API client (same-origin /api)
  src/proxy.ts        redirects for logged-in / logged-out pages
e2e/                  Playwright browser tests + fixture PDFs
eval/                 evaluation documents, questions and results
docker-compose.yml    db + api + web, one command
render.yaml           Render blueprint for the API
DEPLOY.md             step-by-step deployment
CLAUDE.md             rules for AI coding assistants
```

## API

| Method | Endpoint | |
|---|---|---|
| POST | `/api/auth/signup` · `/login` · `/logout` | accounts |
| GET | `/api/auth/me` | current user |
| GET · POST | `/api/documents` | list · upload (multipart `files`) |
| GET · DELETE | `/api/documents/:id` | details + versions · delete everything |
| POST | `/api/documents/:id/versions` | upload a new version (multipart `file`) |
| GET | `/api/documents/:id/file` | the original PDF (owner only) |
| POST | `/api/chat` | `{ question, conversationId?, documentIds? }` → verified answer + sources |
| GET · DELETE | `/api/conversations` · `/:id` | history |
