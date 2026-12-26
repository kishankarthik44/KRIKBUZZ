import 'dotenv/config';
import { execSync } from 'node:child_process';
import { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type { AiCommentaryPayload, BallEvent } from '../shared/src/types.js';
import { UnconfiguredLlmProvider } from '../server/src/ai/llmProvider.js';
import { createPrismaClient } from '../server/src/db/prisma.js';
import { makeDeliverySpec } from '../server/src/engine/cricketRules.js';
import { startServer, type RunningServer } from '../server/src/index.js';

function deriveTestDatabaseUrl(): string {
  const base =
    process.env.DATABASE_URL ??
    'postgresql://postgres:postgres@127.0.0.1:5432/krikbuzz_live?schema=public';
  const parsed = new URL(base);
  parsed.pathname = '/krikbuzz_live_test';
  return parsed.toString();
}

async function ensureTestDatabaseExists(testDbUrl: string): Promise<void> {
  const adminUrl = new URL(testDbUrl);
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

describe('Phase 5 Audit — Complete Multi-Batch Cursor Replay (Zero Silent Omissions)', () => {
  const testDbUrl = deriveTestDatabaseUrl();
  let prisma: ReturnType<typeof createPrismaClient>;
  let server: RunningServer | null = null;

  beforeAll(async () => {
    await ensureTestDatabaseExists(testDbUrl);
    execSync('npx prisma migrate deploy', {
      env: { ...process.env, DATABASE_URL: testDbUrl },
      stdio: 'pipe',
    });
    prisma = createPrismaClient(testDbUrl);
    await prisma.$connect();
  });

  beforeEach(async () => {
    if (server) {
      await server.close();
      server = null;
    }
    await prisma.$executeRawUnsafe(
      'TRUNCATE TABLE ai_commentaries, innings_summaries, predictions, chat_messages, balls, innings, match_cycles, matches, users RESTART IDENTITY CASCADE',
    );
  });

  afterAll(async () => {
    if (server) {
      await server.close();
      server = null;
    }
    if (prisma) {
      await prisma.$disconnect();
    }
  });

  it('streams every single missed ball across multiple internal REST and WS cursor batches without omissions or duplicates', async () => {
    // Use tiny batch size (5) across 17 seeded balls + 3 live balls (total 20 = 4 internal batches!)
    server = await startServer({
      prisma,
      config: { PORT: 0, DATABASE_URL: testDbUrl },
      autoStartEngine: false,
      useAdvisoryLock: false,
      llmProvider: new UnconfiguredLlmProvider(),
      replayBatchSize: 5,
      commentaryBatchWindowMs: 0,
      enableAiBackgroundWorkers: true,
    });

    for (let i = 0; i < 17; i++) {
      await server.engine.stepOnce(makeDeliverySpec(i % 2 === 0 ? 'SINGLE' : 'DOT'));
    }

    // Wait deterministically for all 17 async commentary rows to finish persisting
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      if ((await prisma.aICommentary.count({ where: { matchId: 'demo' } })) >= 17) {
        break;
      }
      await new Promise((r) => setTimeout(r, 40));
    }

    // 1. REST balls replay across 4 internal cursor batches (5+5+5+2 = 17)
    const restBallsRes = await fetch(`${server.baseUrl}/api/matches/demo/balls?since=0`);
    expect(restBallsRes.status).toBe(200);
    const restBallsBody = (await restBallsRes.json()) as { balls: BallEvent[] };
    expect(restBallsBody.balls.map((b) => b.seq)).toEqual(
      Array.from({ length: 17 }, (_, i) => i + 1),
    );

    // 2. REST commentary replay across multiple internal cursor batches
    const restCommRes = await fetch(`${server.baseUrl}/api/matches/demo/commentary?since=0`);
    expect(restCommRes.status).toBe(200);
    const restCommBody = (await restCommRes.json()) as { commentary: AiCommentaryPayload[] };
    expect(restCommBody.commentary.length).toBe(17);

    // 3. WebSocket multi-batch replay WITH live balls 18, 19, 20 arriving mid-replay!
    server.wsHub.setTestReplayDelayMs(80);
    const ws = new WebSocket(`${server.wsBaseUrl}/ws?matchId=demo&since=0`);

    const receivedSeqs = await new Promise<number[]>((resolve, reject) => {
      const seqs: number[] = [];
      const timer = setTimeout(() => {
        ws.close();
        reject(new Error(`Timed out waiting for 20 balls; received ${seqs.length}`));
      }, 8000);

      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString()) as { type: string; seq?: number };
        if (msg.type === 'ball' && typeof msg.seq === 'number') {
          seqs.push(msg.seq);
          if (seqs.length >= 20) {
            clearTimeout(timer);
            ws.close();
            resolve(seqs);
          }
        }
      });

      ws.once('open', () => {
        setTimeout(() => {
          void (async () => {
            await server!.engine.stepOnce(makeDeliverySpec('FOUR')); // seq 18 (mid-replay)
            await server!.engine.stepOnce(makeDeliverySpec('SIX')); // seq 19 (mid-replay)
            await new Promise((r) => setTimeout(r, 140));
            await server!.engine.stepOnce(makeDeliverySpec('SINGLE')); // seq 20 (live)
          })();
        }, 25);
      });

      ws.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });

    expect(receivedSeqs).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    expect(new Set(receivedSeqs).size).toBe(20);
  });
});
