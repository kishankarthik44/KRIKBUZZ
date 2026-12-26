# Krikbuzz Live — Technical Decisions Log

## Phases 1 & 2 Decisions (Preserved)
1. Single deployable Node service serving React SPA, REST API, and native `ws` WebSockets.
2. Pure cricket rules engine (`cricketRules.ts`) separated from Prisma I/O (`matchEngine.ts`).
3. Dedicated `pg.Client` session advisory lock + `SELECT ... FOR UPDATE` row locking for monotonic `seq` and zero over-boundary prediction races.
4. Race-free WS replay (`REPLAYING` -> DB query -> synchronous single-tick drain -> `LIVE`).
5. `bcryptjs` + signed Bearer JWT with DB-authoritative `fan` / `admin` roles, `403` on signup self-assignment, and CLI-only admin seeding (`npm run admin:seed`).
6. Exactly-once compare-and-set prediction scoring (`10/3/0`, extras included, `VOID` on incomplete overs).
7. Project-local `embedded-postgres` dev helper (`npm run db:local`) keeping production 100% standard `DATABASE_URL` PostgreSQL.

---

## Phase 3 Decisions

### 8. Native `fetch` Provider Adapters (Gemini + Groq) Behind `LlmProvider` Interface
- **Decision**: Implement lightweight, zero-extra-dependency Gemini (`generativelanguage.googleapis.com`) and Groq (`api.groq.com`) adapters using Node 26 native `fetch`, wrapped in `ResilientLlmClient` with `AbortController` timeouts, concurrency semaphore, exponential backoff retries, and `429` cooldown.
- **Why**: Keeps bundle & install footprint minimal, avoids SDK breaking-change churn on Node 26, sends Gemini keys strictly via `x-goog-api-key` header (never URL query params), and makes provider swapping (`AI_PROVIDER=gemini|groq`) and deterministic unit-test mocking effortless.

### 9. Exact-Matchup Fact Caching + Micro-Batching for 34,560 Deliveries/Day
- **Decision**: Cache AI commentary by exact `(bowler, batsman, outcome, wicketType, runsOffBat, extras, overPhase)` (skipping innings/match-ending balls) and batch queued deliveries in `AiCommentaryService` with a bounded queue cap (`AI_COMMENTARY_QUEUE_MAX=50`).
- **Why**: 1 ball every 2.5s generates 34,560 deliveries/day (~1.24M by Jan 31). Exact-matchup caching slashes repeated API requests by ~70–85% without sacrificing factual grounding, micro-batching handles recovery/bursts efficiently, and the bounded queue prevents OOM during extended outages.

### 10. Separate `type: "commentary"` WebSocket Event + Join on Replay
- **Decision**: Broadcast `ball` immediately after PostgreSQL commit, run AI commentary asynchronously via `setImmediate`, persist in `ai_commentaries`, broadcast `{ type: "commentary", seq, commentary }`, and join `aiCommentary` on REST/WS `since=` replay queries.
- **Why**: Preserves sub-10ms live ball fan-out even if an LLM stalls for 8 seconds, while guaranteeing reconnecting fans recover commentary seamlessly.

### 11. Whitelisted Deterministic Stats + Post-Generation Numeric Validator for Ask the Match
- **Decision**: Compute every answer statistic via whitelisted Prisma queries, never give the LLM database/SQL access, block prompt-injection patterns up front, and validate every number in the LLM response against computed facts before returning.
- **Why**: Even if an LLM hallucinates a number (tested explicitly with a mock LLM outputting `"999 boundaries"`), the grounding validator catches it and serves the exact verified deterministic answer.

### 12. Fail-Safe (`HTTP 503`) vs Transparent Fallback Split
- **Decision**:
  - **Commentary, Ask the Match, Innings Summary**: Fall back transparently to verified deterministic stats/text (`isFallback: true`) during provider outages so the live broadcast never breaks.
  - **AI Chat Moderation (`M5`)**: Fails **closed/safely** with **HTTP `503`** (`MODERATION_UNAVAILABLE`) when the LLM provider is unconfigured, times out, or returns malformed JSON — never persisting or broadcasting unmoderated user messages.
- **Why**: Content safety must fail closed rather than silently allowing toxic messages during an outage, whereas match telemetry/commentary can degrade gracefully to 100% accurate deterministic facts.

### 13. Non-Destructive Additive Phase 3 Migration
- **Decision**: Add nullable/defaulted metadata columns (`provider`, `isFallback`, `cacheHit`, `errorReason`, `updatedAt` on `ai_commentaries`; `matchId`, `highlights`, `aiStatus`, `aiProvider`, `aiModel`, `isFallback`, `updatedAt` on `innings_summaries`).
- **Why**: Preserves all existing development database records (`913+` balls across 4+ match cycles) cleanly without resets.

---

## Phase 4 Decisions

### 14. Server-Rendered Statistical Claims Over Post-Hoc Number-Only Checks
- **Decision**: Render 100% of statistical claims, player names, and figures in `AskMatchService` and `InningsSummaryService` directly from validated PostgreSQL fields, restricting the LLM to non-numeric, non-entity framing lead-ins/headline tags validated by `validateNonFactualLeadIn()`.
- **Why**: Checking that output numbers appear somewhere in `facts` still allows subtle entity-swap hallucinations (e.g., attributing the top scorer's runs to a bowler). Server-rendered claims make factual drift architecturally impossible.

### 15. Security-First Service Worker + Client Timestamped Offline Snapshot
- **Decision**: Combine `client/public/sw.js` (caching static shell + public GET match endpoints while strictly bypassing `/api/auth`, `Authorization` headers, `/predictions/me`, `/ws`, and non-`GET` calls) with `localStorage` timestamped scorecard snapshots + server `Cache-Control: no-store, private` on auth routes.
- **Why**: Guarantees instant offline viewing with an explicit cached timestamp, seamless `since=<lastSeq>` WebSocket replay on reconnect, and zero risk of leaking auth tokens or private user payloads into shared caches.

### 16. Progressive Web Speech API With Zero Mandatory Dependencies
- **Decision**: Feature-detect `SpeechRecognition || webkitSpeechRecognition` and `speechSynthesis`, pipe final transcripts directly into `POST /api/matches/:id/ask`, map all permission/mic errors clearly, and preserve text input seamlessly on unsupported browsers.
- **Why**: Adds zero bundle bloat and works cleanly across desktop/mobile Chrome, Safari, Edge, and unsupported browsers alike.

### 17. Complete Internal Cursor-Batched Replay & Long-Term Memory Bounds
- **Decision**: Stream REST (`GET /api/matches/:id/balls?since=`, `/commentary?since=`) and WebSocket `since=` replay using **500-row internal PostgreSQL cursor batches** with HTTP/WS drain backpressure (never truncating or silently omitting missed balls), sweep stale keys in `RollingWindowRateLimiter` above `5,000` entries, enable `trust proxy`, pin `prisma@6.19.3` in Docker Stage 2, and use `npm ci --include=dev` in `render.yaml` builds.
- **Why**: Guarantees complete ordered replay even if a client reconnects thousands of balls behind while keeping RAM bounded across 30+ days (~1.24M deliveries) and avoiding Render/Docker `NODE_ENV=production` build/migration traps.

