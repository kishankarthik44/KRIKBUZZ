import 'dotenv/config';
import WebSocket from 'ws';
import type {
  AskMatchResponse,
  AuthResponse,
  BallEvent,
  MatchSummary,
  WsServerMessage,
} from '../shared/src/types.js';

/**
 * End-to-end public acceptance test harness.
 * Run against a deployed HTTPS URL once live:
 *   TARGET_URL=https://your-app.onrender.com npm run test:acceptance
 *
 * Defaults to local single-service server (http://127.0.0.1:4000) for pre-deploy dry runs.
 */
const TARGET_URL = (process.env.TARGET_URL ?? 'http://127.0.0.1:4000').replace(/\/+$/, '');
const CLIENT_COUNT = Number.parseInt(process.env.ACCEPTANCE_CLIENTS ?? '50', 10);
const DELIVERIES_TARGET = Number.parseInt(process.env.ACCEPTANCE_DELIVERIES ?? '10', 10);

function toWsBase(httpBase: string): string {
  const parsed = new URL(httpBase);
  parsed.protocol = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
  return parsed.toString().replace(/\/+$/, '');
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)] ?? 0;
}

function assert(cond: unknown, msg: string): void {
  if (!cond) {
    throw new Error(`ASSERTION FAILED: ${msg}`);
  }
}

async function main(): Promise<void> {
  const wsBase = toWsBase(TARGET_URL);
  console.log(`[Acceptance] Target HTTP: ${TARGET_URL}`);
  console.log(`[Acceptance] Target WS:   ${wsBase}`);

  // 1. Health, Readiness & PWA Assets
  const healthRes = await fetch(`${TARGET_URL}/api/health`);
  assert(healthRes.status === 200, `GET /api/health returned ${healthRes.status}`);
  assert(
    JSON.stringify(await healthRes.json()) === '{"status":"ok"}',
    'GET /api/health must return exact {"status":"ok"}',
  );

  const readyRes = await fetch(`${TARGET_URL}/api/health/ready`);
  assert(readyRes.status === 200, `GET /api/health/ready returned ${readyRes.status}`);
  const readyJson = (await readyRes.json()) as {
    status: string;
    database: string;
    runtime?: { aiConfigured: boolean; aiProvider: string };
  };
  assert(readyJson.database === 'connected', 'Database must be connected');

  const manifestRes = await fetch(`${TARGET_URL}/manifest.webmanifest`);
  const swRes = await fetch(`${TARGET_URL}/sw.js`);
  assert(manifestRes.status === 200, 'manifest.webmanifest must return 200');
  assert(swRes.status === 200, 'sw.js must return 200');

  // 2. Match "demo" live check
  const matchRes = await fetch(`${TARGET_URL}/api/matches/demo`);
  assert(matchRes.status === 200, 'GET /api/matches/demo must return 200');
  const { match } = (await matchRes.json()) as { match: MatchSummary };
  assert(match.id === 'demo', 'Match ID must be "demo"');
  const startSeq = match.currentSeq;

  // 3. Auth signup, login, role enforcement (fan -> 403 on simulate, self-assign admin -> 403)
  const uniqueEmail = `acceptance-${Date.now()}@example.com`;
  const escRes = await fetch(`${TARGET_URL}/api/auth/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'Escalation Check',
      email: `esc-${uniqueEmail}`,
      password: 'AcceptancePass123!',
      role: 'admin',
    }),
  });
  assert(escRes.status === 403, `Self-assign admin expected 403, got ${escRes.status}`);

  const signupRes = await fetch(`${TARGET_URL}/api/auth/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'Acceptance Fan',
      email: uniqueEmail,
      password: 'AcceptancePass123!',
    }),
  });
  assert(signupRes.status === 201, `Signup expected 201, got ${signupRes.status}`);
  const auth = (await signupRes.json()) as AuthResponse;
  assert(auth.user.role === 'fan', 'Public signup must create role="fan"');

  const loginRes = await fetch(`${TARGET_URL}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: uniqueEmail, password: 'AcceptancePass123!' }),
  });
  assert(loginRes.status === 200, `Login expected 200, got ${loginRes.status}`);

  const fanSimRes = await fetch(`${TARGET_URL}/api/matches/demo/simulate`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${auth.token}` },
  });
  assert(fanSimRes.status === 403, `Fan simulate expected 403, got ${fanSimRes.status}`);

  // 4. Ask the Match (grounded answer + unsupported refusal)
  const askRes = await fetch(`${TARGET_URL}/api/matches/demo/ask`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ question: 'Who is the top scorer?' }),
  });
  assert(askRes.status === 200, `Ask expected 200, got ${askRes.status}`);
  const askJson = (await askRes.json()) as AskMatchResponse;
  assert(askJson.supported && askJson.grounded, 'Ask top scorer must be supported and grounded');

  const refusalRes = await fetch(`${TARGET_URL}/api/matches/demo/ask`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ question: 'What is the stadium weather right now?' }),
  });
  const refusalJson = (await refusalRes.json()) as AskMatchResponse;
  assert(refusalJson.supported === false, 'Unsupported weather question must be refused');

  // 5. Leaderboard & Summaries
  const lbRes = await fetch(`${TARGET_URL}/api/matches/demo/leaderboard`);
  assert(lbRes.status === 200, 'Leaderboard must return 200');
  const sumRes = await fetch(`${TARGET_URL}/api/matches/demo/summaries?limit=5`);
  assert(sumRes.status === 200, 'Summaries must return 200');

  // 6. 50 Concurrent WebSocket Clients + Ball Cadence + <1000ms Delivery Latency
  console.log(
    `[Acceptance] Opening ${CLIENT_COUNT} concurrent WebSocket clients from since=${startSeq} (waiting for ${DELIVERIES_TARGET} live deliveries/client)...`,
  );
  const sockets: WebSocket[] = [];
  const allLatencies: number[] = [];
  let missed = 0;
  let duplicates = 0;
  let outOfOrder = 0;

  try {
    const perClientPromises = Array.from({ length: CLIENT_COUNT }, () => {
      const ws = new WebSocket(`${wsBase}/ws?matchId=demo&since=${startSeq}`);
      sockets.push(ws);
      const seqs: number[] = [];
      const seen = new Set<number>();
      let lastSeq = 0;

      return new Promise<number[]>((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new Error(`WS client timed out with ${seqs.length}/${DELIVERIES_TARGET} balls`));
        }, DELIVERIES_TARGET * 3500 + 15_000);

        ws.on('message', (raw) => {
          const recvMs = Date.now();
          const msg = JSON.parse(raw.toString()) as WsServerMessage;
          if (msg.type !== 'ball') return;

          const ball = msg as BallEvent;
          if (seen.has(ball.seq)) duplicates += 1;
          seen.add(ball.seq);
          if (lastSeq > 0 && ball.seq <= lastSeq) outOfOrder += 1;
          lastSeq = ball.seq;
          seqs.push(ball.seq);

          // Only measure live delivery latency for newly bowled balls (seq > startSeq + 1)
          if (ball.seq > startSeq + 1) {
            allLatencies.push(Math.max(0, recvMs - ball.serverSentAtMs));
          }

          if (seqs.length >= DELIVERIES_TARGET) {
            clearTimeout(timer);
            resolve(seqs);
          }
        });

        ws.on('error', (err) => {
          clearTimeout(timer);
          reject(err);
        });
      });
    });

    const clientSeqLists = await Promise.all(perClientPromises);
    for (const seqs of clientSeqLists) {
      const first = seqs[0] ?? 0;
      const last = seqs[seqs.length - 1] ?? 0;
      const expected = last - first + 1;
      missed += Math.max(0, expected - new Set(seqs).size);
    }

    // 7. Reconnect Replay Check (REST + WS since=startSeq)
    const replaySince = Math.max(0, startSeq - 5);
    const restReplayRes = await fetch(`${TARGET_URL}/api/matches/demo/balls?since=${replaySince}`);
    assert(restReplayRes.status === 200, 'REST replay must return 200');
    const restReplay = (await restReplayRes.json()) as { balls: BallEvent[] };
    assert(restReplay.balls.length >= DELIVERIES_TARGET, 'REST replay must return all missed balls');

    allLatencies.sort((a, b) => a - b);
    const avgLatencyMs =
      allLatencies.reduce((s, v) => s + v, 0) / Math.max(1, allLatencies.length);
    const p95LatencyMs = percentile(allLatencies, 95);
    const maxLatencyMs = allLatencies[allLatencies.length - 1] ?? 0;

    const report = {
      targetUrl: TARGET_URL,
      aiConfigured: readyJson.runtime?.aiConfigured ?? false,
      aiProvider: readyJson.runtime?.aiProvider ?? 'unknown',
      concurrentClients: CLIENT_COUNT,
      deliveriesPerClient: DELIVERIES_TARGET,
      missedDeliveries: missed,
      duplicateDeliveries: duplicates,
      outOfOrderDeliveries: outOfOrder,
      avgLatencyMs: Number(avgLatencyMs.toFixed(2)),
      p95LatencyMs,
      maxLatencyMs,
      within1000msTarget: maxLatencyMs <= 1000,
    };

    console.log('\n=== PUBLIC ACCEPTANCE TEST SUMMARY ===');
    console.log(JSON.stringify(report, null, 2));

    assert(missed === 0, `Expected 0 missed deliveries, got ${missed}`);
    assert(duplicates === 0, `Expected 0 duplicates, got ${duplicates}`);
    assert(outOfOrder === 0, `Expected 0 out-of-order, got ${outOfOrder}`);
    assert(maxLatencyMs <= 1000, `Max latency ${maxLatencyMs}ms exceeded 1000ms target`);
    console.log('[Acceptance] PASSED all checks.');
  } finally {
    for (const ws of sockets) {
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        ws.close();
      }
    }
  }
}

main().catch((err) => {
  console.error('[Acceptance] FAILED:', err);
  process.exit(1);
});
