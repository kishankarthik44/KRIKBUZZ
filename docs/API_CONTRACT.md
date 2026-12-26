# Krikbuzz Live — API & WebSocket Contract

Base URL (single-service backend / production): `http://localhost:4000`  
Vite Dev Frontend (proxies `/api` and `/ws` to `:4000`): `http://localhost:5173`

All protected endpoints expect `Authorization: Bearer <jwt>`.  
Error responses consistently return `{ "error": "<ERROR_CODE>", "message": "<human-readable detail>" }`.

---

## 1. Health, Match, Replay, Commentary & Summary Endpoints

### `GET /api/health`
Returns `200 OK`: `{ "status": "ok" }`

### `GET /api/health/ready`
Production operational readiness probe verifying PostgreSQL connectivity (`SELECT 1`), simulator status, WebSocket client count, AI provider status, commentary queue depth, and process uptime (`200` ready / `503` degraded).

### `GET /api/matches` / `GET /api/matches/:id`
Returns live match summaries with scoreboard and recent 30 deliveries (each ball includes `aiCommentary` when available).

### `GET /api/matches/:id/balls?since=<seq>`
Returns `200 OK`: `{ "balls": [BallEvent, ...] }` strictly after `since` in ascending `seq` order, with attached `aiCommentary` for seamless reconnect recovery.

### `GET /api/matches/:id/commentary?since=<seq>`
Returns `200 OK`: `{ "commentary": [AiCommentaryPayload, ...] }` containing persisted AI/fallback commentary records strictly after `since` in ascending `seq` order.

### `GET /api/matches/:id/summaries?limit=10`
Returns `200 OK`:
```json
{
  "matchId": "demo",
  "summaries": [
    {
      "id": "...",
      "matchId": "demo",
      "cycleNumber": 4,
      "inningsNumber": 1,
      "battingTeam": "Bengaluru Blazers",
      "bowlingTeam": "Mumbai Mavericks",
      "totalRuns": 183,
      "totalWickets": 6,
      "overs": "20.0",
      "runRate": 9.15,
      "fours": 16,
      "sixes": 8,
      "extras": 9,
      "topScorer": "V. Kohli",
      "topScorerRuns": 68,
      "bestBowler": "J. Bumrah",
      "bestBowlerFigures": "3/24",
      "highlights": [
        "Highlight 1...",
        "Highlight 2...",
        "Highlight 3..."
      ],
      "aiStatus": "COMPLETED",
      "aiProvider": "gemini",
      "aiModel": "gemini-3.5-flash-lite",
      "isFallback": false,
      "createdAt": "..."
    }
  ]
}
```

### `POST /api/matches/:id/simulate` *(Admin Only)*
Advances match by `1..6` deliveries (default `1`), serialized with auto-ticks (`401` unauth, `403` fan, `200` admin).

---

## 2. Ask the Match (M6)

### `POST /api/matches/:id/ask`
Answers factual match questions using whitelisted deterministic PostgreSQL statistics, optional LLM phrasing, post-generation numeric grounding validation, and prompt-injection guardrails.

- **Rate Limit**: Rolling window (`ASK_RATE_LIMIT_MAX` / `ASK_RATE_LIMIT_WINDOW_MS`, default 15 req / 60s -> `429` + `Retry-After`).
- **Exact Request Body**:
  ```json
  {
    "question": "Who is the top scorer?"
  }
  ```
- **Response `200 OK`**:
  ```json
  {
    "answer": "R. Sharma is the top scorer in Innings 2 with 57 runs off 32 balls (4 fours, 4 sixes, SR 178.13).",
    "supported": true,
    "intent": "TOP_SCORER",
    "grounded": true,
    "groundingMode": "server-rendered-facts",
    "isFallback": false,
    "provider": "gemini",
    "model": "gemini-3.5-flash-lite",
    "context": {
      "matchId": "demo",
      "cycleNumber": 4,
      "innings": 2,
      "battingTeam": "Mumbai Mavericks",
      "bowlingTeam": "Bengaluru Blazers",
      "score": "97/2",
      "overs": "10.3",
      "runRate": 9.24
    },
    "facts": {
      "topScorer": "R. Sharma",
      "runs": 57,
      "balls": 32,
      "fours": 4,
      "sixes": 4,
      "strikeRate": 178.13
    },
    "claims": [
      { "label": "Top Scorer", "value": "R. Sharma" },
      { "label": "Runs", "value": "57" }
    ],
    "ballRefs": [
      { "seq": 913, "over": "10.3", "label": "1", "outcome": "SINGLE", "summary": "R. Sharma 1 run(s) off C. Green" }
    ]
  }
  ```
- **Supported Intents**: `TOP_SCORER`, `MOST_WICKETS`, `CURRENT_RUN_RATE`, `BOUNDARIES`, `LAST_OVER`, `RUNS_REQUIRED`, `HIGHEST_STRIKE_RATE`, `MATCH_STATUS`.
- **Refusals (`supported: false`, `intent: "UNSUPPORTED"`)**: Prompt-injection attempts and unsupported/unavailable questions (weather, stadium attendance, odds, external history).
- **Error Responses**: `400` invalid question, `404` unknown match, `429` rate limit exceeded.

---

## 3. Authentication, Predictions & Leaderboard (Phase 2 Preserved)

- `POST /api/auth/signup` (`{ email, password, name }`) -> `201` `{ token, user }` (`role: "fan"`, `403` on self-assigned role, `409` duplicate, `429` rate limit)
- `POST /api/auth/login` (`{ email, password }`) -> `200` `{ token, user }` (`401` invalid credentials, `429` rate limit)
- `GET /api/auth/me` -> `200` `{ user }` (`401` invalid/expired JWT)
- `POST /api/matches/:id/predictions` (`{ innings, over, bucket }` where `over` is 1-indexed `1..20` and `bucket` is `"0-5" | "6-10" | "11+"`) -> `201` / `400` / `401` / `409`
- `GET /api/matches/:id/predictions/me` -> `200` `{ predictions }`
- `GET /api/matches/:id/leaderboard` -> `200` `{ matchId, scope: "all_cycles", leaderboard }`

---

## 4. Realtime Fan Chat & LLM Moderation (M5)

### `GET /api/matches/:id/chat?limit=50`
Returns `200 OK`: `{ "matchId": "demo", "messages": [...], "moderationNotice": { "provider": "...", "isAiModerated": true | false } }`

### `POST /api/matches/:id/chat` *(Authenticated)*
- **Body**: `{ "text": "..." }` (`1..500` trimmed chars)
- **Rate Limit**: Rolling 10-second window, max **5 messages** per authenticated user -> `429` + `Retry-After`.
- **LLM Moderation**: Runs strictly before DB insert and WS broadcast.
- **Responses**:
  - `201 Created`: `{ "message": ChatMessageRecord, "moderation": { "provider": "...", "isAiModerated": true } }`
  - `400 Bad Request`: Empty/invalid payload.
  - `401 Unauthorized`: Missing/invalid JWT.
  - `422 Unprocessable Entity`: Blocked abuse/harassment/hate/threats/spam (`MESSAGE_MODERATION_BLOCKED`, never persisted or broadcast).
  - `429 Too Many Requests`: Rolling 5/10s rate limit exceeded.
  - `503 Service Unavailable`: AI moderation provider temporarily unavailable or unconfigured (`MODERATION_UNAVAILABLE`, fails safely without persisting or broadcasting).

---

## 5. WebSocket Contract (`WS /ws?matchId=demo&since=<seq>`)

| `type` | Trigger | Key Fields |
| --- | --- | --- |
| `"ball"` | Live delivery or `since` replay | `seq`, `ballId`, `matchId`, `innings`, `over`, `outcome`, `scoreboard`, `commentary`, `aiCommentary`, `batsman`, `bowler`, `timestamp`, `serverSentAtMs` |
| `"commentary"` | Async AI/fallback commentary completes | `matchId`, `seq`, `ballId`, `commentary` (`content`, `status`, `isFallback`, `cacheHit`, `provider`, `model`, `latencyMs`) |
| `"innings_summary"` | Async 3-highlight summary completes | `matchId`, `summary` (`InningsSummaryRecord` with 3 `highlights`, `aiStatus`, `isFallback`) |
| `"snapshot"` | Initial connect when `since` omitted | `matchId`, `currentSeq`, `match`, `timestamp` |
| `"prediction_settled"` | Over completed or early innings end | `matchId`, `cycleNumber`, `innings`, `over`, `actualRuns`, `actualBucket`, `settlements[]` |
| `"leaderboard_update"` | After over settlement | `matchId`, `scope: "all_cycles"`, `leaderboard[]` |
| `"chat"` | Approved chat message persisted | `matchId`, `message` |
| `"error"` | Invalid query or unknown match | `code`, `message` (closes `1008`/`1011`) |
