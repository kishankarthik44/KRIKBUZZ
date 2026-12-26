import 'dotenv/config';
import { execSync } from 'node:child_process';
import { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type { BallEvent } from '../shared/src/types.js';
import { hashMatchLockKey, PostgresAdvisoryLock } from '../server/src/db/advisoryLock.js';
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

function collectWsBalls(
  url: string,
  targetCount: number,
  timeoutMs = 10_000,
): Promise<{ balls: BallEvent[]; ws: WebSocket }> {
  return new Promise((resolve, reject) => {
    const balls: BallEvent[] = [];
    const ws = new WebSocket(url);

    const timer = setTimeout(() => {
      ws.close();
      reject(
        new Error(
          `Timed out waiting for ${targetCount} balls from ${url}; received ${balls.length} (seqs: ${balls.map((b) => b.seq).join(',')})`,
        ),
      );
    }, timeoutMs);

    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString()) as { type: string } & BallEvent;
      if (msg.type === 'ball') {
        balls.push(msg);
        if (balls.length >= targetCount) {
          clearTimeout(timer);
          resolve({ balls, ws });
        }
      }
    });

    ws.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

describe('Krikbuzz Live — API, Replay, Looping, Concurrency & Restart Persistence', () => {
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

  it('serves GET /api/health, GET /api/matches, and REST replay GET /api/matches/:id/balls?since=<seq>', async () => {
    server = await startServer({
      prisma,
      config: { PORT: 0, DATABASE_URL: testDbUrl, BALL_INTERVAL_MS: 2500 },
      autoStartEngine: false,
      useAdvisoryLock: false,
    });

    const healthRes = await fetch(`${server.baseUrl}/api/health`);
    expect(healthRes.status).toBe(200);
    expect(await healthRes.json()).toEqual({ status: 'ok' });

    // Generate 5 deliveries explicitly
    for (let i = 0; i < 5; i++) {
      await server.engine.stepOnce(makeDeliverySpec(i % 2 === 0 ? 'FOUR' : 'SINGLE'));
    }

    const matchesRes = await fetch(`${server.baseUrl}/api/matches`);
    expect(matchesRes.status).toBe(200);
    const matchesBody = (await matchesRes.json()) as {
      matches: Array<{ id: string; currentSeq: number; scoreboard: { runs: number } }>;
    };
    expect(matchesBody.matches).toHaveLength(1);
    expect(matchesBody.matches[0]?.id).toBe('demo');
    expect(matchesBody.matches[0]?.currentSeq).toBe(5);
    expect(matchesBody.matches[0]?.scoreboard.runs).toBe(14); // 4+1+4+1+4

    const replayRes = await fetch(`${server.baseUrl}/api/matches/demo/balls?since=2`);
    expect(replayRes.status).toBe(200);
    const replayBody = (await replayRes.json()) as { balls: BallEvent[] };
    expect(replayBody.balls.map((b) => b.seq)).toEqual([3, 4, 5]);
    expect(replayBody.balls.every((b) => b.type === 'ball' && b.matchId === 'demo')).toBe(true);

    // Invalid query & missing match validation
    const badSince = await fetch(`${server.baseUrl}/api/matches/demo/balls?since=-5`);
    expect(badSince.status).toBe(400);

    const missingMatch = await fetch(`${server.baseUrl}/api/matches/unknown/balls?since=0`);
    expect(missingMatch.status).toBe(404);
  });

  it('transitions innings, loops into a new match cycle, and keeps seq strictly increasing', async () => {
    // Use a 1-over match so 12 legal balls complete a full 2-innings cycle + 13th ball starts Cycle #2!
    server = await startServer({
      prisma,
      config: { PORT: 0, DATABASE_URL: testDbUrl, BALL_INTERVAL_MS: 2500 },
      autoStartEngine: false,
      useAdvisoryLock: false,
      oversPerInnings: 1,
    });

    const events: BallEvent[] = [];
    // Innings 1: 6 singles -> score 6/0 (1.0 ov), Target 7
    for (let i = 0; i < 6; i++) {
      const ev = await server.engine.stepOnce(makeDeliverySpec('SINGLE'));
      expect(ev).not.toBeNull();
      if (ev) events.push(ev);
    }

    const lastInnings1 = events[5];
    expect(lastInnings1?.innings).toBe(1);
    expect(lastInnings1?.scoreboard.matchStatus).toBe('INNINGS_COMPLETE');
    expect(lastInnings1?.scoreboard.runs).toBe(6);

    // Innings 2: TWO fours -> 8/0 -> chases target 7 in 2 balls!
    const chase1 = await server.engine.stepOnce(makeDeliverySpec('FOUR'));
    const chase2 = await server.engine.stepOnce(makeDeliverySpec('FOUR'));
    expect(chase1?.innings).toBe(2);
    expect(chase1?.scoreboard.target).toBe(7);
    expect(chase2?.innings).toBe(2);
    expect(chase2?.scoreboard.matchStatus).toBe('MATCH_COMPLETE');
    expect(chase2?.scoreboard.resultText).toContain('won by 10 wickets');

    // Next delivery must automatically start Cycle #2, Innings #1, with seq = 9!
    const cycle2Ball1 = await server.engine.stepOnce(makeDeliverySpec('SIX'));
    expect(cycle2Ball1?.cycleNumber).toBe(2);
    expect(cycle2Ball1?.innings).toBe(1);
    expect(cycle2Ball1?.seq).toBe(9);
    expect(cycle2Ball1?.scoreboard.runs).toBe(6);

    // Verify both InningsSummary rows were persisted for Cycle #1
    const summaries = await prisma.inningsSummary.findMany({ orderBy: { inningsNumber: 'asc' } });
    expect(summaries).toHaveLength(2);
    expect(summaries[0]?.totalRuns).toBe(6);
    expect(summaries[1]?.totalRuns).toBe(8);
  });

  it('enforces unique prediction constraint per user, match cycle, innings, and over', async () => {
    server = await startServer({
      prisma,
      config: { PORT: 0, DATABASE_URL: testDbUrl, BALL_INTERVAL_MS: 2500 },
      autoStartEngine: false,
      useAdvisoryLock: false,
    });

    const user = await prisma.user.create({
      data: {
        email: 'fan@krikbuzz.live',
        username: 'fan1',
        passwordHash: 'placeholder-hash',
        displayName: 'Fan One',
      },
    });
    const cycle = await prisma.matchCycle.findFirstOrThrow({ where: { matchId: 'demo' } });
    const innings = await prisma.innings.findFirstOrThrow({ where: { matchCycleId: cycle.id } });

    await prisma.prediction.create({
      data: {
        userId: user.id,
        matchCycleId: cycle.id,
        inningsId: innings.id,
        inningsNumber: 1,
        overNumber: 0,
        predictionType: 'OVER_RUNS_BUCKET',
        predictedValue: '8-12',
      },
    });

    await expect(
      prisma.prediction.create({
        data: {
          userId: user.id,
          matchCycleId: cycle.id,
          inningsId: innings.id,
          inningsNumber: 1,
          overNumber: 0,
          predictionType: 'OVER_RUNS_BUCKET',
          predictedValue: '13+',
        },
      }),
    ).rejects.toThrow();
  });

  it('replays missed balls on WebSocket reconnect without duplicates or gaps before live deliveries', async () => {
    server = await startServer({
      prisma,
      config: { PORT: 0, DATABASE_URL: testDbUrl, BALL_INTERVAL_MS: 2500 },
      autoStartEngine: false,
      useAdvisoryLock: false,
    });

    // Balls 1..3 while connected
    const initialPromise = collectWsBalls(`${server.wsBaseUrl}/ws?matchId=demo&since=0`, 3);
    await new Promise((r) => setTimeout(r, 80));
    await server.engine.stepOnce(makeDeliverySpec('SINGLE'));
    await server.engine.stepOnce(makeDeliverySpec('DOUBLE'));
    await server.engine.stepOnce(makeDeliverySpec('FOUR'));

    const { balls: initialBalls, ws: ws1 } = await initialPromise;
    expect(initialBalls.map((b) => b.seq)).toEqual([1, 2, 3]);
    ws1.close();

    // Balls 4..7 happen while client is disconnected
    await server.engine.stepOnce(makeDeliverySpec('DOT'));
    await server.engine.stepOnce(makeDeliverySpec('SIX'));
    await server.engine.stepOnce(makeDeliverySpec('WIDE'));
    await server.engine.stepOnce(makeDeliverySpec('WICKET'));

    // Reconnect with since=3 -> expect 4,5,6,7 replayed + 8,9 live!
    const reconnectPromise = collectWsBalls(`${server.wsBaseUrl}/ws?matchId=demo&since=3`, 6);
    await new Promise((r) => setTimeout(r, 120));
    await server.engine.stepOnce(makeDeliverySpec('SINGLE'));
    await server.engine.stepOnce(makeDeliverySpec('FOUR'));

    const { balls: reconnectedBalls, ws: ws2 } = await reconnectPromise;
    ws2.close();

    expect(reconnectedBalls.map((b) => b.seq)).toEqual([4, 5, 6, 7, 8, 9]);
  });

  it('handles concurrent replay and live deliveries without gaps, duplicates, or out-of-order messages', async () => {
    server = await startServer({
      prisma,
      config: { PORT: 0, DATABASE_URL: testDbUrl, BALL_INTERVAL_MS: 2500 },
      autoStartEngine: false,
      useAdvisoryLock: false,
    });

    // Seed balls 1..5 in DB
    for (let i = 0; i < 5; i++) {
      await server.engine.stepOnce(makeDeliverySpec('SINGLE'));
    }

    // Force a 180ms delay during WS DB replay so live balls 6,7,8,9 fire MID-REPLAY!
    server.wsHub.setTestReplayDelayMs(180);

    const clientPromise = collectWsBalls(`${server.wsBaseUrl}/ws?matchId=demo&since=0`, 11);

    // Wait 40ms so client is registered in REPLAYING state & paused in DB replay window
    await new Promise((r) => setTimeout(r, 40));
    await server.engine.stepOnce(makeDeliverySpec('FOUR')); // seq 6 (mid-replay)
    await server.engine.stepOnce(makeDeliverySpec('SIX')); // seq 7 (mid-replay)
    await server.engine.stepOnce(makeDeliverySpec('DOT')); // seq 8 (mid-replay)
    await server.engine.stepOnce(makeDeliverySpec('DOUBLE')); // seq 9 (mid-replay)

    // Wait for replay drain + LIVE transition, then emit balls 10 & 11
    await new Promise((r) => setTimeout(r, 220));
    await server.engine.stepOnce(makeDeliverySpec('SINGLE')); // seq 10 (live)
    await server.engine.stepOnce(makeDeliverySpec('FOUR')); // seq 11 (live)

    const { balls, ws } = await clientPromise;
    ws.close();

    expect(balls.map((b) => b.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    expect(new Set(balls.map((b) => b.seq)).size).toBe(11);
  });

  it('persists match state across server restarts and prevents duplicate simulator workers via advisory lock', async () => {
    // Boot server #1 with advisory lock enabled
    const server1 = await startServer({
      config: { PORT: 0, DATABASE_URL: testDbUrl, BALL_INTERVAL_MS: 60_000 },
      autoStartEngine: true,
      useAdvisoryLock: true,
    });

    // Verify a second advisory lock for "demo" is rejected while server #1 holds it
    const competingLock = new PostgresAdvisoryLock(testDbUrl, hashMatchLockKey('demo'));
    const acquiredBySecondWorker = await competingLock.tryAcquire();
    expect(acquiredBySecondWorker).toBe(false);

    // Emit 4 deterministic balls before restart
    await server1.engine.stepOnce(makeDeliverySpec('FOUR'));
    await server1.engine.stepOnce(makeDeliverySpec('SIX'));
    await server1.engine.stepOnce(makeDeliverySpec('WIDE'));
    const lastBeforeRestart = await server1.engine.stepOnce(makeDeliverySpec('WICKET'));

    expect(lastBeforeRestart?.seq).toBe(4);
    expect(lastBeforeRestart?.scoreboard.runs).toBe(11);
    expect(lastBeforeRestart?.scoreboard.wickets).toBe(1);
    expect(lastBeforeRestart?.scoreboard.legalBalls).toBe(3);

    // Shut down server #1 completely (simulating process restart)
    await server1.close();

    // Boot brand-new server #2 against the SAME database
    server = await startServer({
      config: { PORT: 0, DATABASE_URL: testDbUrl, BALL_INTERVAL_MS: 60_000 },
      autoStartEngine: true,
      useAdvisoryLock: true,
    });

    const matchRes = await fetch(`${server.baseUrl}/api/matches/demo`);
    expect(matchRes.status).toBe(200);
    const { match } = (await matchRes.json()) as {
      match: {
        currentSeq: number;
        scoreboard: { runs: number; wickets: number; legalBalls: number; overs: string };
      };
    };
    expect(match.currentSeq).toBe(4);
    expect(match.scoreboard.runs).toBe(11);
    expect(match.scoreboard.wickets).toBe(1);
    expect(match.scoreboard.legalBalls).toBe(3);
    expect(match.scoreboard.overs).toBe('0.3');

    // Next ball continues seamlessly at seq=5, legalBalls=4 (overs 0.4), runs=13
    const firstAfterRestart = await server.engine.stepOnce(makeDeliverySpec('DOUBLE'));
    expect(firstAfterRestart?.seq).toBe(5);
    expect(firstAfterRestart?.scoreboard.runs).toBe(13);
    expect(firstAfterRestart?.scoreboard.wickets).toBe(1);
    expect(firstAfterRestart?.scoreboard.overs).toBe('0.4');
  });

  it('does not allow slow or failing async AI hooks to block ball delivery', async () => {
    server = await startServer({
      prisma,
      config: { PORT: 0, DATABASE_URL: testDbUrl, BALL_INTERVAL_MS: 2500 },
      autoStartEngine: false,
      useAdvisoryLock: false,
    });

    // Attach a slow 1500ms listener AND a failing listener
    server.engine.onBallCommitted(async () => {
      await new Promise((r) => setTimeout(r, 1500));
    });
    server.engine.onBallCommitted(async () => {
      throw new Error('Simulated AI provider outage');
    });

    const startMs = Date.now();
    const ball = await server.engine.stepOnce(makeDeliverySpec('SIX'));
    const elapsedMs = Date.now() - startMs;

    expect(ball?.seq).toBe(1);
    expect(elapsedMs).toBeLessThan(500);
  });
});
