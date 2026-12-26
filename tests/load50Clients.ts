import 'dotenv/config';
import { execSync } from 'node:child_process';
import { Client } from 'pg';
import WebSocket from 'ws';
import type { WsServerMessage } from '../shared/src/types.js';
import type {
  LlmGenerateOptions,
  LlmGenerateResult,
  LlmProvider,
} from '../server/src/ai/llmProvider.js';
import { createPrismaClient } from '../server/src/db/prisma.js';
import { startServer, type RunningServer } from '../server/src/index.js';

const CLIENT_COUNT = Number.parseInt(process.env.LOAD_CLIENTS ?? '50', 10);
const DELIVERIES_PER_CLIENT = Number.parseInt(process.env.LOAD_DELIVERIES ?? '10', 10);
const BALL_INTERVAL_MS = Number.parseInt(process.env.LOAD_INTERVAL_MS ?? '2500', 10);

interface ClientStats {
  id: number;
  receivedSeqs: number[];
  latenciesMs: number[];
  duplicates: number;
  outOfOrder: number;
  missed: number;
  commentaryUpdates: number;
}

/**
 * Simulated async AI provider with realistic ~120ms latency used during the local
 * 50-client load test so we verify live WebSocket fan-out performance while async
 * AI commentary jobs are actively running and broadcasting in parallel.
 */
class LoadTestAsyncAiProvider implements LlmProvider {
  readonly name = 'mock' as const;
  readonly model = 'load-test-async-sim';
  readonly isConfigured = true;
  public completedJobs = 0;

  async generate(options: LlmGenerateOptions): Promise<LlmGenerateResult> {
    const start = Date.now();
    await new Promise((r) => setTimeout(r, 120));
    this.completedJobs += 1;

    if (options.jsonMode) {
      return {
        text: JSON.stringify({ items: [] }),
        provider: this.name,
        model: this.model,
        latencyMs: Date.now() - start,
      };
    }

    // Echo bowler/batsman from the JSON payload so grounding validator accepts it.
    const bowlerMatch = options.userPrompt.match(/"bowler":"([^"]+)"/);
    const batsmanMatch = options.userPrompt.match(/"batsman":"([^"]+)"/);
    const outcomeMatch = options.userPrompt.match(/"outcome":"([^"]+)"/);
    const bowler = bowlerMatch?.[1] ?? 'Bowler';
    const batsman = batsmanMatch?.[1] ?? 'Batter';
    const outcome = outcomeMatch?.[1] ?? 'DELIVERY';

    return {
      text: `${bowler} delivers to ${batsman} for a ${outcome.toLowerCase()} in the live T20 contest.`,
      provider: this.name,
      model: this.model,
      latencyMs: Date.now() - start,
    };
  }
}

function deriveLoadTestDatabaseUrl(): string {
  const base =
    process.env.DATABASE_URL ??
    'postgresql://postgres:postgres@127.0.0.1:5432/krikbuzz_live?schema=public';
  const parsed = new URL(base);
  parsed.pathname = '/krikbuzz_live_test';
  return parsed.toString();
}

async function ensureDatabaseExists(dbUrl: string): Promise<void> {
  const adminUrl = new URL(dbUrl);
  const dbName = adminUrl.pathname.replace(/^\//, '');
  adminUrl.pathname = '/postgres';
  adminUrl.search = '';

  const client = new Client({ connectionString: adminUrl.toString() });
  await client.connect();
  try {
    const exists = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [dbName]);
    if (exists.rowCount === 0) {
      await client.query(`CREATE DATABASE "${dbName}"`);
    }
  } finally {
    await client.end();
  }
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)] ?? 0;
}

async function main(): Promise<void> {
  const externalWsBaseUrl = process.env.TARGET_WS_URL;
  let server: RunningServer | null = null;
  let wsBaseUrl = externalWsBaseUrl ?? '';
  const asyncAiProvider = new LoadTestAsyncAiProvider();

  if (!externalWsBaseUrl) {
    const testDbUrl = deriveLoadTestDatabaseUrl();
    await ensureDatabaseExists(testDbUrl);
    execSync('npx prisma migrate deploy', {
      env: { ...process.env, DATABASE_URL: testDbUrl },
      stdio: 'pipe',
    });

    const prisma = createPrismaClient(testDbUrl);
    await prisma.$connect();
    await prisma.$executeRawUnsafe(
      'TRUNCATE TABLE ai_commentaries, innings_summaries, predictions, chat_messages, balls, innings, match_cycles, matches, users RESTART IDENTITY CASCADE',
    );
    await prisma.$disconnect();

    server = await startServer({
      config: {
        PORT: 0,
        DATABASE_URL: testDbUrl,
        BALL_INTERVAL_MS,
      },
      autoStartEngine: false,
      useAdvisoryLock: false,
      llmProvider: asyncAiProvider,
      commentaryBatchWindowMs: 0,
      enableAiBackgroundWorkers: true,
    });
    wsBaseUrl = server.wsBaseUrl;
  }

  console.log(
    `[LoadTest] Connecting ${CLIENT_COUNT} concurrent WS clients to ${wsBaseUrl}/ws?matchId=demo&since=0 (target: ${DELIVERIES_PER_CLIENT} live deliveries/client @ ${BALL_INTERVAL_MS}ms cadence with active async AI jobs)...`,
  );

  const clients: ClientStats[] = [];
  const sockets: WebSocket[] = [];

  try {
    await Promise.all(
      Array.from({ length: CLIENT_COUNT }, (_, idx) => {
        const stats: ClientStats = {
          id: idx + 1,
          receivedSeqs: [],
          latenciesMs: [],
          duplicates: 0,
          outOfOrder: 0,
          missed: 0,
          commentaryUpdates: 0,
        };
        clients.push(stats);

        return new Promise<void>((resolve, reject) => {
          const ws = new WebSocket(`${wsBaseUrl}/ws?matchId=demo&since=0`);
          sockets.push(ws);
          ws.once('open', () => resolve());
          ws.once('error', reject);
        });
      }),
    );

    console.log(`[LoadTest] All ${CLIENT_COUNT} clients connected. Starting live deliveries...`);

    const allDone = Promise.all(
      sockets.map((ws, idx) => {
        const stats = clients[idx]!;
        const seen = new Set<number>();
        let lastSeq = 0;

        return new Promise<void>((resolve, reject) => {
          const timeoutMs = DELIVERIES_PER_CLIENT * BALL_INTERVAL_MS + 15_000;
          const timer = setTimeout(() => {
            reject(
              new Error(
                `Client #${stats.id} timed out with ${stats.receivedSeqs.length}/${DELIVERIES_PER_CLIENT} deliveries`,
              ),
            );
          }, timeoutMs);

          ws.on('message', (raw) => {
            const receivedAtMs = Date.now();
            const parsed = JSON.parse(raw.toString()) as WsServerMessage;
            if (parsed.type === 'commentary') {
              stats.commentaryUpdates += 1;
              return;
            }
            if (parsed.type !== 'ball') return;

            const latencyMs = Math.max(0, receivedAtMs - parsed.serverSentAtMs);
            if (seen.has(parsed.seq)) {
              stats.duplicates += 1;
            }
            seen.add(parsed.seq);

            if (lastSeq > 0 && parsed.seq <= lastSeq) {
              stats.outOfOrder += 1;
            }
            lastSeq = parsed.seq;

            stats.receivedSeqs.push(parsed.seq);
            stats.latenciesMs.push(latencyMs);

            if (stats.receivedSeqs.length >= DELIVERIES_PER_CLIENT) {
              clearTimeout(timer);
              resolve();
            }
          });

          ws.on('error', (err) => {
            clearTimeout(timer);
            reject(err);
          });
        });
      }),
    );

    const startedAt = Date.now();
    if (server) {
      await server.engine.start();
    }

    await allDone;
    // Allow final async AI commentary job a brief moment to settle
    await new Promise((r) => setTimeout(r, 250));
    const totalDurationMs = Date.now() - startedAt;

    let totalReceived = 0;
    let totalMissed = 0;
    let totalDuplicates = 0;
    let totalOutOfOrder = 0;
    let totalCommentaryUpdates = 0;
    const allLatencies: number[] = [];

    for (const c of clients) {
      totalReceived += c.receivedSeqs.length;
      totalDuplicates += c.duplicates;
      totalOutOfOrder += c.outOfOrder;
      totalCommentaryUpdates += c.commentaryUpdates;
      allLatencies.push(...c.latenciesMs);

      const firstSeq = c.receivedSeqs[0] ?? 0;
      const lastSeq = c.receivedSeqs[c.receivedSeqs.length - 1] ?? 0;
      const expectedUniqueCount = lastSeq - firstSeq + 1;
      const actualUniqueCount = new Set(c.receivedSeqs).size;
      c.missed = Math.max(0, expectedUniqueCount - actualUniqueCount);
      totalMissed += c.missed;
    }

    allLatencies.sort((a, b) => a - b);
    const avgLatencyMs =
      allLatencies.reduce((sum, v) => sum + v, 0) / Math.max(1, allLatencies.length);
    const p95LatencyMs = percentile(allLatencies, 95);
    const maxLatencyMs = allLatencies[allLatencies.length - 1] ?? 0;
    const minLatencyMs = allLatencies[0] ?? 0;

    const summary = {
      concurrentClients: CLIENT_COUNT,
      deliveriesPerClientTarget: DELIVERIES_PER_CLIENT,
      ballIntervalMs: BALL_INTERVAL_MS,
      activeAiJobsEnabled: true,
      aiJobsExecuted: asyncAiProvider.completedJobs,
      totalCommentaryBroadcastsReceived: totalCommentaryUpdates,
      totalDeliveriesReceived: totalReceived,
      totalDurationMs,
      missedDeliveries: totalMissed,
      duplicateDeliveries: totalDuplicates,
      outOfOrderDeliveries: totalOutOfOrder,
      minLatencyMs: Number(minLatencyMs.toFixed(2)),
      avgLatencyMs: Number(avgLatencyMs.toFixed(2)),
      p95LatencyMs: Number(p95LatencyMs.toFixed(2)),
      maxLatencyMs: Number(maxLatencyMs.toFixed(2)),
      within1000msTarget: maxLatencyMs <= 1000,
    };

    console.log('\n=== 50-CLIENT WEBSOCKET LOAD TEST RESULTS (WITH ACTIVE AI JOBS) ===');
    console.log(JSON.stringify(summary, null, 2));

    if (
      totalMissed > 0 ||
      totalDuplicates > 0 ||
      totalOutOfOrder > 0 ||
      maxLatencyMs > 1000
    ) {
      console.error('[LoadTest] FAILED quality thresholds!');
      process.exitCode = 1;
    } else {
      console.log('[LoadTest] PASSED all reliability and <1000ms latency targets with active AI jobs.');
    }
  } finally {
    for (const ws of sockets) {
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        ws.close();
      }
    }
    if (server) {
      await server.close();
    }
  }
}

main().catch((err) => {
  console.error('[LoadTest] Fatal error:', err);
  process.exit(1);
});
