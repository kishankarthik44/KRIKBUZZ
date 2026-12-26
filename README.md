# Krikbuzz Live

**Real-time T20 cricket broadcast scoreboard, race-free WebSocket replay engine, transactional over predictions, AI-moderated fan chat, grounded Voice & Text Ask the Match, 3-highlight innings summaries, and installable Offline PWA.**

Built for **India AI Open Round 2 — Full Stack Developer Build Track**.

---

## Key Features

- **Always-Running T20 Match Engine (`"demo"`)**: Delivers 1 ball every `2.5s` with authentic cricket laws (dots, 1/2/3, 4s, 6s, wickets, wides, no-balls with bat runs, strike & bowler rotation, legal-ball overs and run rate, target chasing, all-out, innings transitions, and automatic match looping).
- **Atomic Persistence & Race-Free Replay**: Commits every ball, scoreboard snapshot, and over settlement inside one PostgreSQL transaction (`SELECT ... FOR UPDATE`) before broadcasting; streams complete missed history via internal 500-row cursor batches with zero gaps, zero duplicates, and zero silent omissions.
- **Authentication & Server-Side Roles**: `bcrypt` password hashing, signed Bearer JWTs, DB-authoritative `fan` / `admin` roles, explicit `403` rejection on signup privilege escalation, CLI-only admin provisioning (`npm run admin:seed`), serialized admin simulation (`POST /api/matches/:id/simulate`), and IP auth rate limiting.
- **Over Predictions & Cumulative Leaderboard**: 1-indexed overs (`1..20`), shared `FOR UPDATE` over-boundary locking (including illegal first deliveries), `@@unique` duplicate protection, atomic exactly-once `10 / 3 / 0` scoring (extras included, `VOID` on incomplete overs), deterministic 5-level tie-breaking, and real-time WebSocket settlement updates.
- **Realtime Fan Chat & LLM Moderation (M5)**: Persistent PostgreSQL history, rolling `5 messages / 10s` per-user rate limiting (`429`), XSS-safe plain-text rendering, structured Gemini/Groq LLM moderation (`422` on abuse, allowing legitimate sporting criticism), and fail-safe `503` when moderation is unavailable.
- **Async AI Commentary, Grounded Ask the Match (M6) & Innings Summaries (G2)**: Non-blocking `setImmediate` commentary with exact-matchup fact caching, micro-batching, bounded queues, and restart recovery; server-rendered factual claims on `POST /api/matches/:id/ask` preventing number & entity-swap hallucinations; async 3-highlight innings summaries.
- **Bonus Features**:
  - **Installable Offline PWA**: Web App Manifest, original SVG + 192px/512px PNG icons, security-first Service Worker (`sw.js`, never caching auth/private endpoints), timestamped offline scorecard cache, and automatic missed-ball replay upon reconnect.
  - **Voice Ask the Match**: Progressive Web Speech API microphone input + optional spoken answers (`speechSynthesis`) with graceful permission error handling and preserved text input on unsupported browsers.

---

## Architecture Summary

One deployable Node.js service serves the React/Vite production bundle (`dist/client/`), Express REST API (`/api/*`), and native `ws` WebSocket hub (`/ws`) backed by PostgreSQL + Prisma.

- Full architecture, locking proofs, AI quota math, and 100k-fan scaling blueprint: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- Complete REST & WebSocket schema contract: [docs/API_CONTRACT.md](docs/API_CONTRACT.md)
- Technical decisions & tradeoffs: [docs/DECISIONS.md](docs/DECISIONS.md)
- Code walkthrough & mentor Q&A guide: [docs/WALKTHROUGH.md](docs/WALKTHROUGH.md)
- Production deployment runbook (Railway `railway.json`, Render `render.yaml`, Docker, managed PostgreSQL): [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)

---

## Local Setup

### Prerequisites
- Node.js `>= 20` (verified on Node `v26.13.0` / npm `11.20.0`)
- PostgreSQL `>= 15` (or use the included zero-global-install project-local PostgreSQL 17 helper via `npm run db:local`)

### Steps

```bash
# 1. Install dependencies
npm install

# 2. Configure environment (never commit .env)
cp .env.example .env
# Set JWT_SECRET (>=32 random chars) and GEMINI_API_KEY or GROQ_API_KEY in .env

# 3. Optional: start project-local PostgreSQL 17 if no system Postgres/Docker is installed
npm run db:local

# 4. Apply non-destructive Prisma migrations
npm run db:migrate:deploy

# 5. Start development servers (Vite HMR :5173 + Express/WS :4000)
npm run dev
```

### Single-Service Production Build & Start

```bash
npm run build
npm run start
```

### Provision an Admin Account (No Hardcoded Credentials)

```bash
npm run admin:seed -- --email=admin@yourdomain.com --password="StrongUniquePassword123!" --name="Match Referee"
```

---

## API Contract Quick Reference

| Endpoint | Auth | Purpose |
| --- | --- | --- |
| `GET /api/health` | Public | Liveness probe returning exact `{"status":"ok"}` |
| `GET /api/health/ready` | Public | Readiness & operational diagnostics (DB, simulator, WS, AI) |
| `GET /api/matches` / `GET /api/matches/:id` | Public | Match list / live scoreboard + recent balls with AI commentary |
| `GET /api/matches/:id/balls?since=<seq>` | Public | Complete cursor-batched REST replay (`{"balls":[...]}`) |
| `GET /api/matches/:id/commentary?since=<seq>` | Public | Complete cursor-batched persisted AI commentary replay |
| `GET /api/matches/:id/summaries` | Public | Persisted completed innings summaries (3 grounded highlights) |
| `POST /api/auth/signup` / `POST /api/auth/login` | Public | Fan signup (`role: "fan"`) & login returning `{"token","user"}` |
| `GET /api/auth/me` | Bearer | Authoritative server-side user profile & role |
| `POST /api/matches/:id/simulate` | Admin | Serialized manual simulation (`401` unauth, `403` fan, `200` admin) |
| `POST /api/matches/:id/predictions` | Bearer | Lock over prediction (`{innings, over, bucket}`, `409` if late/dup) |
| `GET /api/matches/:id/leaderboard` | Public | Cumulative all-cycle ranked leaderboard |
| `GET /api/matches/:id/chat` / `POST /api/matches/:id/chat` | Public / Bearer | Persistent chat history & moderated posting (`422` block, `429` 5/10s limit, `503` mod unavailable) |
| `POST /api/matches/:id/ask` | Public | Grounded Q&A (`{"question"}` -> `{"answer", "claims", "ballRefs"}`) |
| `WS /ws?matchId=demo&since=<seq>` | Public | Live `ball`, `commentary`, `innings_summary`, `prediction_settled`, `leaderboard_update`, `chat` |

---

## Automated Verification & Benchmarks

```bash
npm run typecheck       # Strict TypeScript check across shared, client, server, tests
npm run lint            # ESLint across TS, TSX, and Service Worker
npm run build           # Production Vite client + Node server build
npm test                # 31 automated unit + PostgreSQL integration tests (mock LLM providers)
npm run test:load       # 50 concurrent WS clients x 10 live deliveries with active async AI jobs
npm run test:ai:smoke   # Live Gemini/Groq API verification (requires GEMINI_API_KEY or GROQ_API_KEY)
npm run test:acceptance # Public acceptance harness against TARGET_URL (defaults to http://127.0.0.1:4000)
```

---

## Known Limitations

- **Real LLM Provider Credentials Required**: Without `GEMINI_API_KEY` or `GROQ_API_KEY` set in `.env`, commentary/Ask/innings summaries operate transparently in verified deterministic fallback mode (`isFallback: true`), and LLM chat moderation fails safely with HTTP `503` (`MODERATION_UNAVAILABLE`). Run `npm run test:ai:smoke` once a key is configured to verify live Gemini/Groq responses.
- **In-Memory Rate Limiters & Fact Cache**: Optimized for single-service deployment; horizontal scaling to 100k fans requires moving sliding-window limiters and replay/commentary caches to Redis (detailed in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)).
- **Sustained AI Quota Until Jan 31**: At `34,560` balls/day, exact-matchup caching (~70–85% reduction) and batching keep paid Gemini Flash-Lite / Groq costs near ~\$0.10–\$0.25/day; strict free-tier keys fall back transparently to deterministic commentary once daily free RPD is exhausted.
