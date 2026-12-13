# Deploying AskMyDocs (free tiers)

| Part | Where | Cost |
|---|---|---|
| Database (Postgres + pgvector) and stored PDFs | Supabase | Free tier |
| API (Express + ingestion worker) | Render | Free web service |
| Web app (Next.js) | Vercel | Hobby (free) |
| Embeddings + answers | OpenAI | Pay-as-you-go (prepaid) |

The browser only talks to Vercel. Vercel forwards `/api/*` to Render, so the login cookie stays
first-party. Plan about 30–45 minutes. Do the steps in order, because each one needs a URL from the previous one.

---

## 1. Supabase: database

1. Create a project at supabase.com. Pick the region closest to your users (e.g. Mumbai) and save the database password.
2. **Connect → Connection string → "Session pooler"**. Copy it and put your password in it. It looks like
   `postgresql://postgres.<ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres`.
   Use the *session pooler*, not the direct connection: the direct host is IPv6-only and Render can't reach it.
3. **Project Settings → Data API**: turn the Data API off, or remove `public` from the exposed schemas.
   The app never uses it. (Row-level security is also enabled on every table by the migrations, which blocks
   that API even if it stays on. This is just a second lock.)
4. Nothing else is needed: the API's first start creates the `vector` extension and all tables.
   PDFs are stored in Postgres (`STORAGE_DRIVER=postgres`), so Supabase Storage isn't used.

> Free-tier limits to know: the database is capped at a few hundred MB and the project pauses after a
> period of inactivity. Check Supabase's current limits. The 50-documents-per-user and 20 MB-per-file caps
> keep a demo well inside them.

## 2. Render: API

1. Push the repo to GitHub.
2. render.com → **New → Blueprint** → pick the repo. Render reads `render.yaml` and proposes the
   `askmydocs-api` service.
3. Fill in the secrets it asks for:
   - `DATABASE_URL`: the Supabase session-pooler string from step 1
   - `OPENAI_API_KEY`: your key (Render keeps it encrypted; it never goes in git)
   - `CORS_ORIGIN`: leave as `https://placeholder.invalid` for now; you'll set it in step 4
4. Deploy. When it's live, open `https://<your-service>.onrender.com/api/health`. You should see
   `{"status":"ok","db":"ok","pgvector":"…","clientIp":"…"}`.
5. Set `RETRIEVAL_MIN_SIMILARITY` to the value `npm run calibrate` suggested (Environment tab).

> Free web services sleep after ~15 minutes without traffic. The first request after that takes
> about a minute while it wakes up. Open the health URL shortly before a demo or review.

## 3. Vercel: web app

1. vercel.com → **Add New → Project** → import the same repo.
2. **Root Directory: `frontend`**. The framework is detected as Next.js.
3. Environment variable (used at **build** time, so set it before the first deploy):
   - `API_ORIGIN` = `https://<your-service>.onrender.com` (no trailing slash)
4. Deploy and note the URL, e.g. `https://askmydocs.vercel.app`.

## 4. Connect them

1. Render → `askmydocs-api` → Environment: set `CORS_ORIGIN` to the Vercel URL and save (it redeploys).
2. If you change `API_ORIGIN` later, **redeploy on Vercel**: rewrites are fixed at build time.

---

## 5. Check the live deployment

Run through this list on the live URL. Each item is a problem a local setup can't reveal.

- [ ] **Sign up and log in** at the Vercel URL. Reload the dashboard: you stay logged in (cookie works through the proxy).
- [ ] **Client IP**: open `https://<vercel-url>/api/health`. `clientIp` should be **your** public IP
      (compare with any "what is my IP" site). If it shows a Vercel/Render address instead, change `TRUST_PROXY`
      on Render (try `1` or `3`) until it matches. Otherwise rate limits treat all users as one.
- [ ] **Hard spend limit**: in the OpenAI dashboard set a monthly budget (and keep auto-recharge off). The app's own
      caps (`GLOBAL_DAILY_QUESTION_LIMIT`, `GLOBAL_SIGNUPS_PER_DAY`, per-user limits) do not depend on the client IP,
      but the OpenAI-side limit is the one that cannot be bypassed.
- [ ] **Upload a small PDF**: it reaches *Ready*. Ask a question and click a citation: the PDF opens at the page.
- [ ] **Upload a 10–20 MB PDF.** Locally this goes through the Next.js proxy fine (tested at 15 MB). If it fails
      on Vercel with a 413 or 500, Vercel's limit on proxied request bodies is lower than ours. Fallback: lower
      `MAX_UPLOAD_MB` to 4 on Render and say so in the README (honest, simple), or move the frontend to a Render
      web service too, which runs the same Next server we tested.
- [ ] **New version + delete**: upload a new version, check the answer changes; delete, check the answer is gone.
- [ ] **Second account** (private window): sees no documents or conversations from the first.
- [ ] Run the browser tests against the live site:
      `BASE_URL=https://<vercel-url> python e2e/auth_flow.py` (and `documents_flow.py`, `chat_flow.py`).
      The chat test's wording checks were written for the offline stand-in model; with the real model, read any failures before treating them as bugs.

## Environment variables reference

**Render (API)**: set by `render.yaml` unless noted.

| Variable | Value |
|---|---|
| `NODE_ENV` | `production` |
| `DATABASE_URL` | Supabase session-pooler string (secret) |
| `DATABASE_SSL` | `true` |
| `JWT_SECRET` | generated by Render |
| `OPENAI_API_KEY` | secret |
| `OPENAI_CHAT_MODEL` | `gpt-4.1-mini` (the model the eval was run with) |
| `RETRIEVAL_MIN_SIMILARITY` | from `npm run calibrate` |
| `STORAGE_DRIVER` | `postgres` |
| `COOKIE_SECURE` | `true` |
| `CORS_ORIGIN` | the Vercel URL |
| `TRUST_PROXY` | number of proxies in front of the API (verify with `/api/health`). Known limit: anyone who calls the Render URL directly can choose the IP the API sees, so per-IP limits are only a first layer; the per-account login limit and the global daily caps below do not rely on it |
| `LOGIN_EMAIL_LIMIT_PER_HOUR`, `SIGNUP_LIMIT_PER_IP_PER_HOUR`, `GLOBAL_SIGNUPS_PER_DAY` | sign-in / sign-up abuse limits (defaults 20 / 20 / 200) |
| `CHAT_DAILY_QUESTION_LIMIT`, `GLOBAL_DAILY_QUESTION_LIMIT` | questions per user / whole site per 24 h (defaults 200 / 2000) |
| `DB_IDLE_TIMEOUT_MS`, `DB_POOL_MAX`, `DB_STATEMENT_TIMEOUT_MS` | connection pool tuning; idle connections are recycled before Supabase's pooler drops them |
| `STALE_JOB_MINUTES` | a job stuck RUNNING this long is retried (up to 3 attempts), then marked failed |

**Vercel (web)**

| Variable | Value |
|---|---|
| `API_ORIGIN` | `https://<your-service>.onrender.com` |

## Costs and shutting down

- OpenAI is prepaid with auto-recharge off, so spend can't exceed what you loaded. Per-user limits
  (documents, uploads per hour, questions per minute and per day) cap what any one visitor can use.
- When the review is over, delete the Render service, the Vercel project and the Supabase project,
  then revoke the OpenAI key.
