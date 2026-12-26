# Krikbuzz Live — Production Deployment Runbook (Railway, Render & Docker)

This guide covers deploying **Krikbuzz Live** as a single persistent Node.js service with managed PostgreSQL — with **Railway** configured as the primary deployment target via [railway.json](../railway.json) and [Dockerfile](../Dockerfile).

---

## 1. Why a Persistent Node Host (Railway / Render)?

Krikbuzz Live runs:
- An always-on **2.5s T20 Match Engine** (`"demo"`) guarded by PostgreSQL session advisory locks (`pg_try_advisory_lock`).
- Long-lived **native WebSocket** connections on `/ws` (served over `wss://` automatically via Railway HTTPS).
- Bounded in-process async AI workers (`AiCommentaryService`, `InningsSummaryService`).

Serverless functions terminate WebSockets and background timers, so deploy to a persistent container host such as **Railway** paired with **Railway Managed PostgreSQL**.

---

## 2. Deploy on Railway (Primary — Recommended)

Railway automatically detects [railway.json](../railway.json) and builds our multi-stage [Dockerfile](../Dockerfile) (Alpine Node 22 + OpenSSL + pinned `prisma@6.19.3`).

### Step 1: Create Project & Add PostgreSQL
1. In the Railway dashboard, click **New Project -> Deploy from GitHub Repo** and select your public `krikbuzz-live` repository.
2. In the same Railway project canvas, click **+ New -> Database -> Add PostgreSQL**.
3. Wait ~15 seconds for PostgreSQL to become online.

### Step 2: Configure Environment Variables on the `krikbuzz-live` Service
Open your web service -> **Variables** tab and add:

| Variable | Value | Notes |
| --- | --- | --- |
| `NODE_ENV` | `production` | Enables strict `JWT_SECRET` check & production logging |
| `DATABASE_URL` | `${{Postgres.DATABASE_URL}}` | Links directly to your Railway PostgreSQL service |
| `JWT_SECRET` | *(generate a strong random >=32-char string)* | Never commit; server refuses dev default in production |
| `JWT_EXPIRES_IN` | `7d` | Bearer JWT expiration |
| `BALL_INTERVAL_MS` | `2500` | Always-on T20 cadence (1 ball every 2.5s) |
| `AI_PROVIDER` | `gemini` | Or `groq` / `auto` |
| `AI_MODEL` | `gemini-3.5-flash-lite` | Optional override (default for Gemini) |
| `GEMINI_API_KEY` | *(your private Gemini API key)* | Server-side only, never exposed to browser |
| `AI_COMMENTARY_CACHE_ENABLED` | `true` | Slashes repeated commentary API calls by ~70–85% |
| `AI_COMMENTARY_QUEUE_MAX` | `50` | Bounds memory during provider outages |
| `AI_COMMENTARY_BATCH_SIZE` | `3` | Micro-batches queued deliveries |
| `AI_COMMENTARY_BATCH_WINDOW_MS` | `5200` | Batches 2–3 live deliveries per Gemini call (~8 RPM max uncached) |
| `AUTH_RATE_LIMIT_MAX` | `25` | Auth attempts per 15-minute window per IP |
| `ASK_RATE_LIMIT_MAX` | `15` | Ask the Match requests per 60-second window per IP |

> **Port Note**: Do **not** hardcode `PORT` unless desired — Railway injects `PORT` dynamically and Krikbuzz Live binds `0.0.0.0:${PORT}` automatically.

### Step 3: Deploy & Generate Public HTTPS/WSS Domain
1. Railway builds `Dockerfile`, runs `./node_modules/.bin/prisma migrate deploy` (strictly non-destructive!), starts `node dist/server/server/src/index.js`, and verifies `GET /api/health` (`200 {"status":"ok"}`).
2. Go to **Settings -> Networking -> Generate Domain** to get your `https://<app>.up.railway.app` URL (which automatically terminates TLS for both `https://` and `wss://`).
3. Verify `https://<app>.up.railway.app/api/health` and `https://<app>.up.railway.app/api/health/ready`.

### Step 4: Provision Admin Account (Zero Hardcoded Credentials)
Using Railway CLI (`railway ssh` / `railway run`) or the Service Shell inside the production container, run once:
```bash
npm run admin:seed:prod -- --email=admin@yourdomain.com --password="StrongUniquePassword123!" --name="Match Referee"
```
*(In local development with `tsx` installed, `npm run admin:seed -- ...` also works.)*

### Step 5: Run Public Acceptance Verification
From your local workstation:
```powershell
$env:TARGET_URL = "https://<app>.up.railway.app"
npm.cmd run test:acceptance
```

> **Billing Note**: Confirm Railway Hobby/Pro usage charges (~$5/month base + usage for 24/7 Web Service + Postgres) with the account owner before enabling paid tiers.

---

## 3. Alternative Option B — Render Blueprint (`render.yaml`)

1. Connect your GitHub repository in Render (**New -> Blueprint**) using [render.yaml](../render.yaml).
2. Supply `GEMINI_API_KEY` (or `GROQ_API_KEY`) in the Render dashboard.
3. Build runs `npm ci --include=dev && ./node_modules/.bin/prisma generate && npm run build`; start runs `./node_modules/.bin/prisma migrate deploy && npm run start`.

---

## 4. Alternative Option C — Standalone Docker (`Dockerfile`)

```bash
docker build -t krikbuzz-live .
docker run -p 4000:4000 \
  -e NODE_ENV=production \
  -e DATABASE_URL="postgresql://user:pass@host:5432/krikbuzz_live?sslmode=require" \
  -e JWT_SECRET="$(openssl rand -hex 32)" \
  -e AI_PROVIDER="gemini" \
  -e GEMINI_API_KEY="your-server-key" \
  krikbuzz-live
```

---

## 5. Long-Term Operational Health (Sustained Operation Through Jan 31+)

- **Non-Destructive Restarts**: On redeploy or crash, `LiveMatchEngine` restores exact `currentSeq`, cycle, innings, batters, and bowlers from PostgreSQL; `AiCommentaryService.recoverPending()` and `InningsSummaryService.recoverPendingSummaries()` recover recent pending items; `SIGTERM`/`SIGINT` drain in-flight tasks, call `httpServer.closeAllConnections()`, and release the PostgreSQL advisory lock cleanly.
- **Complete Memory-Safe Replay**: `GET /api/matches/:id/balls?since=`, `GET /api/matches/:id/commentary?since=`, and WebSocket `since=` replay stream every missed ball in **500-row internal PostgreSQL cursor batches** with backpressure — never silently omitting deliveries even after 30+ days (~1.24M balls).
- **Bounded Caches & Rate Limiters**: `RollingWindowRateLimiter` sweeps stale keys above `5,000` entries; `AiCommentaryService` bounds queue (`50`) and fact LRU cache (`2,000`).
