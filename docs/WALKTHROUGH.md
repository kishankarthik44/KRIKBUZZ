# Krikbuzz Live — Code Walkthrough & Mentor Guide

Use this walkthrough to explain every layer of Phases 1, 2, and 3 clearly during evaluation Q&A.

---

## 1. Live Delivery vs Async AI Commentary Timeline

1. **t = 0 ms**: `LiveMatchEngine` commits the ball + scoreboard + any completed-over prediction settlement inside one PostgreSQL transaction (`SELECT ... FOR UPDATE`).
2. **t = 2–8 ms**: `LiveWsHub.publishBall()` fans out the ball JSON to all connected clients.
3. **t = 8 ms+ (non-blocking `setImmediate`)**: `AiCommentaryService` enqueues the ball -> checks DB idempotency -> checks exact-matchup cache -> calls `ResilientLlmClient` (or micro-batch) -> validates grounding -> upserts `ai_commentaries` -> broadcasts `{ type: "commentary", seq, commentary }`.
4. **On Outage / Timeout**: `AiCommentaryService` persists accurate deterministic commentary with `status = "FALLBACK"`, `isFallback = true`, and the UI explicitly labels it **`Deterministic Fallback`**.
5. **On Reconnect / Restart**: `GET /api/matches/demo/balls?since=` and `WS /ws?since=` join `aiCommentary`, and `recoverPending('demo')` fills in any balls left pending when the server stopped.

---

## 2. How Ask the Match (`POST /api/matches/:id/ask`) Guarantees Accuracy

Walk judges through `server/src/ai/askMatchService.ts`:
1. **Prompt Injection Filter**: Blocks instructions like `"ignore previous instructions"` or SQL keywords before touching any LLM.
2. **Whitelisted Intent Routing**: Maps to one of 8 deterministic handlers (`TOP_SCORER`, `MOST_WICKETS`, `CURRENT_RUN_RATE`, `BOUNDARIES`, `LAST_OVER`, `RUNS_REQUIRED`, `HIGHEST_STRIKE_RATE`, `MATCH_STATUS`) or refuses (`UNSUPPORTED`) for weather/odds/external queries.
3. **Deterministic Computation**: Computes exact totals, strike rates, boundaries, wickets, and ball `seq` references directly from PostgreSQL.
4. **LLM Phrasing + Numeric Validator**: Passes *only* verified `facts` JSON to the LLM, then checks every number in the LLM's output with `validateAnswerAgainstFacts()`. Any hallucinated figure triggers an automatic fallback to the verified deterministic string.

---

## 3. How AI Chat Moderation (M5) Works

Walk judges through `server/src/services/moderation.ts` and `server/src/routes/chat.ts`:
1. Checks rolling `5 messages / 10 seconds` rate limit (`429`).
2. Fast deterministic pre-filter blocks extreme slurs/threats (`422`) immediately.
3. Calls configured LLM with `<fan_message>...</fan_message>` data delimiting, instructing it to allow sporting criticism while blocking harassment, hate speech, threats, explicit abuse, and spam.
4. Validates structured JSON with Zod (`ALLOW` vs `BLOCK`). Blocked messages return `422` and are never persisted or broadcast.
5. Provider timeout, unconfigured credentials, or malformed JSON throws `ModerationUnavailableError` -> returns **HTTP `503`** safely without persisting or broadcasting.

---

## 4. How AI Innings Summaries (G2) Work

Walk judges through `server/src/ai/inningsSummaryService.ts`:
- At the end of Innings 1 or 2, `LiveMatchEngine` creates the `InningsSummary` row atomically (`aiStatus: "PENDING"`) and starts the next innings immediately.
- Via `setImmediate`, `InningsSummaryService` generates **exact 3 grounded highlights**, validates all numbers against verified stats, atomically updates `where: { id, aiStatus: "PENDING" }` (idempotent), and broadcasts `{ type: "innings_summary", summary }` so the Match Centre updates live.

---

## 5. Offline PWA, Voice Ask & Production Readiness (Phase 4)

1. **Installable PWA & Offline Scorecard** ([client/public/manifest.webmanifest](../client/public/manifest.webmanifest), [client/public/sw.js](../client/public/sw.js), [client/src/lib/offlineCache.ts](../client/src/lib/offlineCache.ts)):
   - Original SVG + 192px/512px PNG icons live under `client/public/icons/`.
   - `sw.js` caches the app shell and safe public read-only match routes while strictly skipping `/api/auth`, `Authorization` headers, `/predictions/me`, `/ws`, and all non-`GET` requests.
   - `useLiveMatch` snapshots the latest public scorecard + `cachedAt` + `lastSeq` in `localStorage`. When offline, an amber banner shows the exact cached timestamp; when connectivity returns (`online` event), it reconnects via `/ws?matchId=demo&since=<lastSeq>` and recovers every missed delivery in order.
2. **Voice Ask the Match** ([client/src/hooks/useVoiceInput.ts](../client/src/hooks/useVoiceInput.ts), [client/src/components/AskMatchPanel.tsx](../client/src/components/AskMatchPanel.tsx)):
   - Progressive Web Speech API (`SpeechRecognition || webkitSpeechRecognition`) pipes recognized speech directly into `POST /api/matches/demo/ask` (rendered from server-verified PostgreSQL facts) with optional `speechSynthesis` readback and full text-input preservation on unsupported browsers.
3. **Production Deployment** ([Dockerfile](../Dockerfile), [render.yaml](../render.yaml), [docs/DEPLOYMENT.md](./DEPLOYMENT.md)):
   - Non-destructive `prisma migrate deploy` on boot, `GET /api/health/ready`, `trust proxy`, `Cache-Control: no-store` on auth routes, bounded 2,000-row replay limits, and automatic rate-limiter key sweeping.

---

## 6. Key Files Cheat Sheet

- [server/src/ai/llmProvider.ts](../server/src/ai/llmProvider.ts) — Gemini & Groq adapters + `ResilientLlmClient` (timeouts, retries, semaphore, cooldown).
- [server/src/ai/commentaryService.ts](../server/src/ai/commentaryService.ts) — Async commentary worker, fact cache, micro-batching, grounding check, restart recovery.
- [server/src/ai/askMatchService.ts](../server/src/ai/askMatchService.ts) — Grounded Ask the Match engine & hallucination validator.
- [server/src/ai/inningsSummaryService.ts](../server/src/ai/inningsSummaryService.ts) — G2 3-highlight innings summary generator & recovery.
- [server/src/services/moderation.ts](../server/src/services/moderation.ts) — `LlmChatModerationService` + fail-safe `503` error.
- [client/src/components/AskMatchPanel.tsx](../client/src/components/AskMatchPanel.tsx) & [InningsSummariesPanel.tsx](../client/src/components/InningsSummariesPanel.tsx) — Phase 3 frontend panels.
- [tests/phase3.test.ts](../tests/phase3.test.ts) & [tests/aiSmoke.ts](../tests/aiSmoke.ts) — Mock-provider test suite vs real-provider smoke script.
