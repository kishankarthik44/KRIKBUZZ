# Krikbuzz Live — System Architecture

## 1. High-Level Overview

Krikbuzz Live runs as **one deployable Node.js service** backed by **PostgreSQL 17** (via Prisma) serving:

1. **Production Frontend** — React + Vite + Tailwind CSS bundle (`dist/client/`), responsive from `320px` phones to `1440px+` desktops.
2. **REST API** — Health, auth, match replay, admin simulation, predictions, leaderboard, fan chat, **Ask the Match**, commentary recovery, and innings summaries.
3. **Real-Time WebSocket Hub** — Native `ws` server on `/ws` with race-free reconnect replay (`ball`, `snapshot`, `commentary`, `innings_summary`, `prediction_settled`, `leaderboard_update`, `chat`, `error`).
4. **Decoupled Server-Side AI Layer** — Modular Gemini & Groq adapters protected by concurrency caps, `AbortController` timeouts, bounded retries, fact-key caching, micro-batching, and post-generation grounding validators.

```mermaid
flowchart LR
    Client["Mobile / Web Client (React)"]
    Client -- "REST: /auth, /matches, /predictions, /chat, /ask" --> Express["Express + Zod + JWT + Rate Limiters"]
    Client <-- "WS: /ws?matchId=demo&since=N" --> WsHub["LiveWsHub (ws)"]

    Engine["LiveMatchEngine (2.5s T20 tick)"]
    Engine -- "1. Atomic Tx: Ball + Innings + Over Settlement" --> PG[("PostgreSQL 17")]
    Engine -- "2. Immediate post-commit ball broadcast" --> WsHub
    Engine -. "3. setImmediate (non-blocking)" .-> CommWorker["AiCommentaryService (Cache + Batch + Bounded Queue)"]
    Engine -. "4. setImmediate (non-blocking)" .-> SumWorker["InningsSummaryService (3 Highlights)"]

    Express -- "Whitelisted SQL stats" --> PG
    Express -- "Ask / LLM Moderation" --> LLM["ResilientLlmClient (Gemini / Groq)"]
    CommWorker -- "Async LLM + Grounding Check" --> LLM
    SumWorker -- "Async 3-Highlight JSON" --> LLM
    CommWorker -- "Persist + WS commentary update" --> PG
    CommWorker -- "type: commentary" --> WsHub
    SumWorker -- "Persist + WS innings_summary" --> PG
    SumWorker -- "type: innings_summary" --> WsHub
```

---

## 2. How AI Commentary Avoids Blocking Live Delivery

Live cricket fans expect the scoreboard to tick every **2.5 seconds** with sub-second latency, whereas external LLM APIs routinely take 300–2,000 ms (or time out during spikes). Mixing them in the same synchronous path would stall the entire match.

Krikbuzz Live keeps them **strictly decoupled**:

1. **Hot Path (Commit + Broadcast First)**: `LiveMatchEngine` commits the `Ball` row + `Innings` update + over prediction settlement inside one PostgreSQL transaction (`SELECT ... FOR UPDATE`), then **immediately** calls `wsHub.publishBall(ballEvent)` (observed 1–8 ms fan-out across 50 concurrent clients).
2. **Async Side-Channel (`setImmediate`)**: Only *after* `publishBall` finishes does the engine invoke `commentaryService.enqueueBallEvent(ballEvent)` via `setImmediate(...)` inside an error-isolated boundary.
3. **Bounded Queue & Duplicate Prevention**:
   - `trackedBallIds` + PostgreSQL `@@unique([matchId, seq])` / `ballId @unique` ensure a ball is never generated twice.
   - `AI_COMMENTARY_QUEUE_MAX` (default `50`) bounds memory: if an LLM outage stalls the worker, excess jobs gracefully settle as transparent deterministic fallback (`isFallback: true`) rather than growing RAM indefinitely.
4. **Separate WebSocket Update + Reconnect Recovery**:
   - When commentary finishes, the worker persists it in `ai_commentaries` linked to `(matchId, ballId, seq)` and broadcasts `{ type: "commentary", seq, commentary }` so clients update that ball card in place.
   - Reconnecting clients automatically recover persisted commentary because `GET /api/matches/:id/balls?since=` and WS `/ws?since=` join `include: { aiCommentary: true }`, and `GET /api/matches/:id/commentary?since=` exposes direct recovery.
   - On server restart, `commentaryService.recoverPending('demo')` scans recent balls missing finalized commentary and finishes them asynchronously.

---

## 3. How Server-Rendered Statistics Prevent Hallucinations (Ask the Match — M6)

Never let an LLM write raw SQL or freely re-type statistical claims. Checking whether an LLM answer contains valid numbers alone is insufficient — an LLM can still swap valid player names onto valid numbers (e.g., crediting a bowler with the top scorer's runs) or invent cricket circumstances.

In `POST /api/matches/:id/ask`, Krikbuzz Live enforces **server-rendered factual grounding**:

1. **Prompt Injection Shield**: Adversarial attempts (`"ignore previous instructions"`, `"print JWT_SECRET"`, `"SELECT * FROM users"`) are intercepted and refused *before* any LLM call.
2. **Whitelisted Statistical Intents**: Only 8 audited PostgreSQL query handlers exist (`TOP_SCORER`, `MOST_WICKETS`, `CURRENT_RUN_RATE`, `BOUNDARIES`, `LAST_OVER`, `RUNS_REQUIRED`, `HIGHEST_STRIKE_RATE`, `MATCH_STATUS`). Anything outside stored match facts returns a clean refusal (`supported: false`).
3. **100% Server-Rendered Factual Claims (`groundingMode: "server-rendered-facts"`)**:
   - PostgreSQL computes the exact `facts`, structured `claims[]`, `ballRefs[]`, and canonical factual statement directly from validated database columns.
   - When an LLM is configured, it may contribute *only* a short non-numeric, non-entity conversational lead-in (`{"leadIn":"..."}`), verified by `validateNonFactualLeadIn()` to contain **zero digits, zero player/team names, and zero invented scene words**.
   - The exact same server-rendered slot guarantee applies to **G2 Innings Summaries** (`InningsSummaryService`): the LLM supplies only 3 short non-numeric editorial headline labels while every run, wicket, over, and player figure is rendered strictly from validated PostgreSQL stats!

---

## 4. Genuine LLM Chat Moderation (M5) & Fail-Safe Outage Handling

`LlmChatModerationService` sits strictly **before** PostgreSQL persistence and WebSocket broadcast on `POST /api/matches/:id/chat`:

1. **Fast Pre-Filter**: Unambiguous extreme slurs/threats are blocked immediately (`422`) without spending an API call.
2. **Untrusted Data Delimiting**: Remaining messages are wrapped in `<fan_message>...</fan_message>` tags with explicit system instructions to **allow** legitimate cricket banter and sporting criticism (*"terrible shot"*, *"weak over"*) while **blocking** harassment, personal attacks, hate speech, threats, explicit abuse, and spam/phishing.
3. **Structured JSON Validation**: The LLM response must pass strict Zod validation (`{ decision: "ALLOW" | "BLOCK", category, reason }`). `BLOCK` returns **HTTP `422`**; nothing is persisted or broadcast.
4. **Fail-Safe Behavior on Outage (`HTTP 503`)**: If the LLM provider is unconfigured, times out (`AI_MODERATION_TIMEOUT_MS`), errors out, or returns invalid JSON, `LlmChatModerationService` throws `ModerationUnavailableError` and the route returns **HTTP `503 Service Unavailable`** — never silently letting unmoderated messages through, and preserving the rolling `5 messages / 10 seconds` (`429`) rate limit.

---

## 5. AI Innings Summaries (G2)

When an innings ends, `LiveMatchEngine` persists the verified `InningsSummary` metrics row (`totalRuns`, `totalWickets`, `overs`, `runRate`, `fours`, `sixes`, `extras`, `topScorer`, `bestBowler`) inside the innings-ending transaction so the next innings starts immediately with **0 ms delay**.

Asynchronously via `setImmediate`, `InningsSummaryService` generates **exact 3 grounded highlights** (`z.array(...).length(3)`), validates every highlight's numbers against verified PostgreSQL stats, atomically updates the row (`updateMany({ where: { id, aiStatus: 'PENDING' } })` for idempotency), and broadcasts `{ type: "innings_summary", summary }` to the Match Centre.

---

## 6. AI Usage, Quotas & Operating Cost Analysis (34,560 Balls/Day Until Jan 31)

At 1 delivery every **2.5 seconds**:
- `24` balls/min · `1,440` balls/hour · **`34,560` balls/day**
- Over **36 days** (Dec 26 – Jan 31) = **~1,244,160 deliveries**

### Why Naive 1-Call-Per-Ball Fails Free Tiers
- Free tiers impose tight daily request ceilings (e.g., Gemini free tier is typically `1,000–1,500` RPD; Groq free tier on `llama-3.1-8b-instant` is typically `14,400` RPD / `30` RPM).
- Making 34,560 raw uncached calls/day would exhaust free tiers in **under 1–10 hours**!

### How Krikbuzz Live Controls Usage & Cost
1. **Exact-Matchup Fact Caching (`AI_COMMENTARY_CACHE_ENABLED=true`)**: Caching by `(bowler, batsman, outcome, wicketType, runsOffBat, extras, overPhase)` eliminates **~70–85%** of repeated LLM calls over sustained 24-hour T20 loops while staying 100% grounded to the exact matchup and outcome.
2. **Micro-Batching (`AI_COMMENTARY_BATCH_SIZE=3`)**: Combines queued balls (e.g. during bursts or startup recovery) into a single structured JSON call, further reducing request count by up to **3x**.
3. **Rate-Limit Cooldown + Transparent Fallback**: On sustained `429` quota exhaustion, `ResilientLlmClient` enters a `15s` cooldown for background commentary so live deliveries transparently use verified deterministic commentary (`isFallback: true`) instead of hammering the provider.
4. **Estimated Paid Cost (Gemini `gemini-3.5-flash-lite` or Groq `llama-3.1-8b-instant`)**:
   - ~140 input tokens + ~35 output tokens per uncached ball.
   - With ~80% cache hit rate (~7,000 uncached calls/day + ~300 innings summaries + moderate Ask/Chat traffic): ~1M input tokens + ~0.25M output tokens/day -> **roughly \$0.10–\$0.25 USD/day** (~\$4–\$9 total through Jan 31 on paid Flash-Lite / Groq developer tiers!).
   - On strict free-tier keys without billing, once daily RPD is reached, commentary/ask/summaries fall back transparently to verified deterministic stats while chat moderation fails safely (`503`) until quota resets or billing is enabled.

---

## 7. Authentication, Predictions & Race-Free Replay (Phases 1 & 2 Preserved)

- **Auth**: bcrypt (`10` rounds), signed Bearer JWT, DB-authoritative `fan` / `admin` roles, `403` on signup role self-assignment, CLI admin seeding (`npm run admin:seed`), IP auth rate limiting.
- **Predictions**: 1-indexed overs (`1..20`), shared `SELECT ... FOR UPDATE` row lock on `matches` preventing over-boundary races (even on an illegal Wide/No-Ball first ball), `@@unique([userId, matchCycleId, inningsNumber, overNumber])`, exactly-once compare-and-set settlement (`10` exact / `3` adjacent / `0` miss, extras included, `VOID` on incomplete overs), cumulative `all_cycles` leaderboard.
- **Race-Free Replay**: `REPLAYING` registration before DB query -> buffer live deliveries arriving mid-query -> synchronous single-tick drain + `seq > lastSentSeq` deduplication -> `LIVE`.

---

## 8. Offline PWA & Reconnect Recovery Architecture

1. **Installable Manifest & Original Icons**: `client/public/manifest.webmanifest` + custom dark-navy/emerald `icon-192.png`, `icon-512.png`, and `icon.svg`.
2. **Security-First Service Worker (`client/public/sw.js`)**:
   - Caches static app shell & public read-only match endpoints (`GET /api/matches`, `/api/matches/:id`, `/leaderboard`, `/summaries`) for offline viewing.
   - **Strictly bypasses caching** for all non-`GET` methods, `/api/auth/*`, `/predictions/me`, `/ws`, any request carrying an `Authorization` header, and any `Cache-Control: no-store` response.
3. **Timestamped Offline Scorecard & Automatic Replay**:
   - `client/src/lib/offlineCache.ts` persists the last known public scorecard, recent balls, `lastSeq`, and exact ISO `cachedAt` timestamp in `localStorage`.
   - When offline, the UI immediately renders the cached scorecard with an unmistakable amber banner showing the exact cached timestamp and `lastSeq`.
   - When connectivity returns (`online` event), `useLiveMatch` reconnects immediately to `/ws?matchId=demo&since=<lastSeq>`, replaying every single missed delivery in exact ascending order with zero gaps or duplicates.

## 9. Scaling to 100,000 Concurrent Fans

1. **Decouple Match Engine + AI Workers from Stateless WS Gateways**: Run 1 advisory-locked Match Engine and dedicated AI worker pool publishing committed events (`ball`, `commentary`, `innings_summary`, `chat`, `leaderboard_update`) to **Redis Pub/Sub / Kafka**, fanned out across 10–20 stateless WebSocket Gateway pods behind Envoy/ALB.
2. **Shared Redis Replay & Commentary Cache**: Store the rolling last ~300 balls (with attached AI commentary) in Redis Streams/Sorted Sets and move the exact-matchup commentary cache into Redis so all workers share cache hits and mass reconnects never stampede PostgreSQL.
3. **Distributed Rate Limiters & Moderation Queue**: Replace in-memory `RollingWindowRateLimiter` maps with **Redis Lua sliding-window scripts** across API pods, and size LLM moderation concurrency with dedicated paid tier RPM + multi-provider failover (Gemini primary -> Groq secondary) so chat stays available under peak load.
4. **PgBouncer, Read Replicas & CDN**: Put PgBouncer in front of PostgreSQL, route `Ask the Match` and leaderboard reads to read replicas, and serve `dist/client/` from a global CDN.
