import 'dotenv/config';
import { execSync } from 'node:child_process';
import jwt from 'jsonwebtoken';
import { Client } from 'pg';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type {
  AuthResponse,
  BallEvent,
  ChatMessageRecord,
  LeaderboardEntry,
  PredictionRecord,
  WsChatMessage,
  WsLeaderboardUpdateMessage,
  WsPredictionSettledMessage,
} from '../shared/src/types.js';
import { ChatPanel } from '../client/src/components/ChatPanel.js';
import { createPrismaClient } from '../server/src/db/prisma.js';
import { makeDeliverySpec } from '../server/src/engine/cricketRules.js';
import { startServer, type RunningServer } from '../server/src/index.js';
import { RollingWindowRateLimiter } from '../server/src/middleware/rateLimiter.js';
import { hashPassword } from '../server/src/services/authService.js';
import { DeterministicAbuseModerationService } from '../server/src/services/moderation.js';
import {
  runsToBucket,
  scorePrediction,
  settleCompletedOver,
} from '../server/src/services/predictionService.js';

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

async function signupFan(
  baseUrl: string,
  input: { name: string; email: string; password: string },
): Promise<AuthResponse> {
  const res = await fetch(`${baseUrl}/api/auth/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  expect(res.status).toBe(201);
  return (await res.json()) as AuthResponse;
}

function waitForWsEvent<T extends { type: string }>(
  ws: WebSocket,
  predicate: (msg: { type: string } & Record<string, unknown>) => boolean,
  timeoutMs = 5000,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.off('message', onMessage);
      reject(new Error('Timed out waiting for WebSocket event'));
    }, timeoutMs);

    const onMessage = (raw: WebSocket.RawData) => {
      const parsed = JSON.parse(raw.toString()) as { type: string } & Record<string, unknown>;
      if (predicate(parsed)) {
        clearTimeout(timer);
        ws.off('message', onMessage);
        resolve(parsed as unknown as T);
      }
    };

    ws.on('message', onMessage);
  });
}

describe('Phase 2 Unit Logic — Prediction Buckets & Safe Rendering', () => {
  it('scores all three buckets accurately (exact = 10, adjacent = 3, non-adjacent = 0)', () => {
    expect(runsToBucket(0)).toBe('0-5');
    expect(runsToBucket(5)).toBe('0-5');
    expect(runsToBucket(6)).toBe('6-10');
    expect(runsToBucket(10)).toBe('6-10');
    expect(runsToBucket(11)).toBe('11+');
    expect(runsToBucket(24)).toBe('11+');

    // Exact matches -> 10 pts
    expect(scorePrediction('0-5', 4)).toEqual({ actualBucket: '0-5', points: 10, status: 'WON' });
    expect(scorePrediction('6-10', 8)).toEqual({ actualBucket: '6-10', points: 10, status: 'WON' });
    expect(scorePrediction('11+', 15)).toEqual({ actualBucket: '11+', points: 10, status: 'WON' });

    // Adjacent matches -> 3 pts
    expect(scorePrediction('0-5', 7)).toEqual({
      actualBucket: '6-10',
      points: 3,
      status: 'PARTIAL',
    });
    expect(scorePrediction('6-10', 3)).toEqual({
      actualBucket: '0-5',
      points: 3,
      status: 'PARTIAL',
    });
    expect(scorePrediction('6-10', 14)).toEqual({
      actualBucket: '11+',
      points: 3,
      status: 'PARTIAL',
    });
    expect(scorePrediction('11+', 9)).toEqual({
      actualBucket: '6-10',
      points: 3,
      status: 'PARTIAL',
    });

    // Non-adjacent -> 0 pts
    expect(scorePrediction('0-5', 12)).toEqual({
      actualBucket: '11+',
      points: 0,
      status: 'LOST',
    });
    expect(scorePrediction('11+', 2)).toEqual({
      actualBucket: '0-5',
      points: 0,
      status: 'LOST',
    });
  });

  it('safely renders XSS payloads as escaped plain text in ChatPanel', () => {
    const xssPayload = '<script>alert("xss")</script><img src=x onerror=alert(1)>';
    const message: ChatMessageRecord = {
      id: 'msg-xss-1',
      matchId: 'demo',
      cycleNumber: 1,
      userId: 'user-1',
      userName: '<b>Attacker</b>',
      userRole: 'fan',
      text: xssPayload,
      createdAt: new Date().toISOString(),
    };

    const html = renderToStaticMarkup(
      React.createElement(ChatPanel, {
        matchId: 'demo',
        messages: [message],
        loading: false,
        loadError: null,
        moderationNotice: { provider: 'deterministic-filter-v1', isAiModerated: false },
        connectionStatus: 'live',
        user: null,
        token: null,
        onMessageSent: () => undefined,
        onOpenAuth: () => undefined,
      }),
    );

    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;');
    expect(html).toContain('&lt;b&gt;Attacker&lt;/b&gt;');
  });
});

describe('Phase 2 Integration — Auth, Roles, Predictions, Leaderboard & Chat', () => {
  const testDbUrl = deriveTestDatabaseUrl();
  const testJwtSecret = 'phase2-integration-test-jwt-secret-key-99999';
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

  it('handles signup, email normalization, login, bcrypt hash protection, duplicate email, bad password, invalid/expired JWT, and privilege escalation', async () => {
    server = await startServer({
      prisma,
      config: {
        PORT: 0,
        DATABASE_URL: testDbUrl,
        JWT_SECRET: testJwtSecret,
        AUTH_RATE_LIMIT_MAX: 50,
      },
      autoStartEngine: false,
      useAdvisoryLock: false,
    });

    // Privilege escalation attempt rejected with 403
    const escalationRes = await fetch(`${server.baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Sneaky User',
        email: 'sneaky@example.com',
        password: 'password123',
        role: 'admin',
      }),
    });
    expect(escalationRes.status).toBe(403);

    // Public signup normalizes email, hashes password, creates role="fan", never leaks passwordHash
    const signupRes = await fetch(`${server.baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Aarav Fan',
        email: '  Aarav@Example.COM ',
        password: 'strongpassword123',
      }),
    });
    expect(signupRes.status).toBe(201);
    const signupData = (await signupRes.json()) as AuthResponse & {
      user: Record<string, unknown>;
    };
    expect(typeof signupData.token).toBe('string');
    expect(signupData.user.email).toBe('aarav@example.com');
    expect(signupData.user.role).toBe('fan');
    expect(signupData.user.passwordHash).toBeUndefined();
    expect(JSON.stringify(signupData)).not.toContain('strongpassword123');

    const dbUser = await prisma.user.findUniqueOrThrow({ where: { email: 'aarav@example.com' } });
    expect(dbUser.passwordHash.startsWith('$2')).toBe(true);
    expect(dbUser.passwordHash).not.toBe('strongpassword123');

    // Duplicate email rejected (case-insensitive)
    const dupRes = await fetch(`${server.baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Aarav Clone',
        email: 'aarav@example.com',
        password: 'anotherpassword',
      }),
    });
    expect(dupRes.status).toBe(409);

    // Incorrect password rejected
    const badPwRes = await fetch(`${server.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'aarav@example.com',
        password: 'wrongpassword',
      }),
    });
    expect(badPwRes.status).toBe(401);

    // Valid login returns token & public user
    const loginRes = await fetch(`${server.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'AARAV@EXAMPLE.COM',
        password: 'strongpassword123',
      }),
    });
    expect(loginRes.status).toBe(200);
    const loginData = (await loginRes.json()) as AuthResponse & { user: Record<string, unknown> };
    expect(loginData.user.passwordHash).toBeUndefined();
    expect(loginData.user.role).toBe('fan');

    // Valid Bearer token works on /api/auth/me
    const meRes = await fetch(`${server.baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${loginData.token}` },
    });
    expect(meRes.status).toBe(200);

    // Invalid JWT rejected
    const invalidJwtRes = await fetch(`${server.baseUrl}/api/auth/me`, {
      headers: { Authorization: 'Bearer not.a.valid.jwt' },
    });
    expect(invalidJwtRes.status).toBe(401);

    // Expired JWT rejected
    const expiredToken = jwt.sign(
      { sub: dbUser.id, email: dbUser.email, role: 'fan' },
      testJwtSecret,
      { expiresIn: -10 },
    );
    const expiredJwtRes = await fetch(`${server.baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${expiredToken}` },
    });
    expect(expiredJwtRes.status).toBe(401);
  });

  it('enforces server-side roles on POST /api/matches/:id/simulate (401 unauth, 403 fan, 200 admin) without seq races', async () => {
    server = await startServer({
      prisma,
      config: {
        PORT: 0,
        DATABASE_URL: testDbUrl,
        JWT_SECRET: testJwtSecret,
        AUTH_RATE_LIMIT_MAX: 50,
      },
      autoStartEngine: false,
      useAdvisoryLock: false,
    });

    // Unauthenticated -> 401
    const unauthRes = await fetch(`${server.baseUrl}/api/matches/demo/simulate`, {
      method: 'POST',
    });
    expect(unauthRes.status).toBe(401);

    // Fan -> 403
    const fan = await signupFan(server.baseUrl, {
      name: 'Regular Fan',
      email: 'regularfan@example.com',
      password: 'password123',
    });
    const fanSimRes = await fetch(`${server.baseUrl}/api/matches/demo/simulate`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${fan.token}` },
    });
    expect(fanSimRes.status).toBe(403);

    // Provision admin directly in DB (same path as admin:seed CLI)
    const adminHash = await hashPassword('AdminSuperSecret123!');
    await prisma.user.create({
      data: {
        email: 'admin@krikbuzz.live',
        displayName: 'Match Referee',
        passwordHash: adminHash,
        role: 'admin',
      },
    });
    const adminLoginRes = await fetch(`${server.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'admin@krikbuzz.live',
        password: 'AdminSuperSecret123!',
      }),
    });
    expect(adminLoginRes.status).toBe(200);
    const adminAuth = (await adminLoginRes.json()) as AuthResponse;
    expect(adminAuth.user.role).toBe('admin');

    // Concurrent manual admin simulate + engine stepOnce -> serialized strictly, unique seqs 1,2,3
    const [r1, r2, stepBall] = await Promise.all([
      fetch(`${server.baseUrl}/api/matches/demo/simulate`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminAuth.token}` },
      }),
      fetch(`${server.baseUrl}/api/matches/demo/simulate`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminAuth.token}` },
      }),
      server.engine.stepOnce(makeDeliverySpec('FOUR')),
    ]);

    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    const b1 = ((await r1.json()) as { ball: BallEvent }).ball;
    const b2 = ((await r2.json()) as { ball: BallEvent }).ball;
    const seqs = [b1.seq, b2.seq, stepBall!.seq].sort((a, b) => a - b);
    expect(seqs).toEqual([1, 2, 3]);
  });

  it('rate-limits excessive authentication attempts with HTTP 429', async () => {
    server = await startServer({
      prisma,
      config: {
        PORT: 0,
        DATABASE_URL: testDbUrl,
        JWT_SECRET: testJwtSecret,
        AUTH_RATE_LIMIT_MAX: 3,
        AUTH_RATE_LIMIT_WINDOW_MS: 60_000,
      },
      autoStartEngine: false,
      useAdvisoryLock: false,
    });

    for (let i = 0; i < 3; i++) {
      const res = await fetch(`${server.baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'nobody@example.com', password: 'wrong' }),
      });
      expect(res.status).toBe(401);
    }

    const throttled = await fetch(`${server.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'nobody@example.com', password: 'wrong' }),
    });
    expect(throttled.status).toBe(429);
    expect(throttled.headers.get('retry-after')).toBeTruthy();
  });

  it('enforces prediction locking (duplicate, late, illegal first ball, boundary race), includes extras, settles idempotently, handles match loops, and broadcasts leaderboard updates', async () => {
    server = await startServer({
      prisma,
      config: {
        PORT: 0,
        DATABASE_URL: testDbUrl,
        JWT_SECRET: testJwtSecret,
        AUTH_RATE_LIMIT_MAX: 50,
      },
      autoStartEngine: false,
      useAdvisoryLock: false,
      oversPerInnings: 2,
    });

    const fanA = await signupFan(server.baseUrl, {
      name: 'Fan Alpha',
      email: 'alpha@example.com',
      password: 'password123',
    });
    const fanB = await signupFan(server.baseUrl, {
      name: 'Fan Beta',
      email: 'beta@example.com',
      password: 'password123',
    });
    const fanC = await signupFan(server.baseUrl, {
      name: 'Fan Gamma',
      email: 'gamma@example.com',
      password: 'password123',
    });

    const ws = new WebSocket(`${server.wsBaseUrl}/ws?matchId=demo&since=0`);
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });

    try {
      // Predict Over 1 before ball 1 is bowled (Fan A: "6-10", Fan B: "0-5", Fan C: "11+")
      const predA1 = await fetch(`${server.baseUrl}/api/matches/demo/predictions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${fanA.token}`,
        },
        body: JSON.stringify({ innings: 1, over: 1, bucket: '6-10' }),
      });
      expect(predA1.status).toBe(201);

      // Duplicate prediction rejected with 409
      const dupPred = await fetch(`${server.baseUrl}/api/matches/demo/predictions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${fanA.token}`,
        },
        body: JSON.stringify({ innings: 1, over: 1, bucket: '11+' }),
      });
      expect(dupPred.status).toBe(409);

      const predB1 = await fetch(`${server.baseUrl}/api/matches/demo/predictions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${fanB.token}`,
        },
        body: JSON.stringify({ innings: 1, over: 1, bucket: '0-5' }),
      });
      expect(predB1.status).toBe(201);

      const predC1 = await fetch(`${server.baseUrl}/api/matches/demo/predictions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${fanC.token}`,
        },
        body: JSON.stringify({ innings: 1, over: 1, bucket: '11+' }),
      });
      expect(predC1.status).toBe(201);

      // Bowl Over 1 with extras included:
      // 1 WIDE (+1) + 1 NO_BALL (+1) + 1 FOUR (+4) + 5 DOTs (0) => 6 legal balls, total = 6 runs ("6-10" bucket!)
      // Notice: without extras, bat runs would be 4 ("0-5"), so this proves extras are included!
      const settledPromise = waitForWsEvent<WsPredictionSettledMessage>(
        ws,
        (m) => m.type === 'prediction_settled',
      );
      const lbPromise = waitForWsEvent<WsLeaderboardUpdateMessage>(
        ws,
        (m) => m.type === 'leaderboard_update',
      );

      await server.engine.stepOnce(makeDeliverySpec('WIDE')); // illegal first ball!

      // Late prediction AFTER illegal first delivery of Over 1 must be rejected!
      const fanLate = await signupFan(server.baseUrl, {
        name: 'Late Fan',
        email: 'late@example.com',
        password: 'password123',
      });
      const lateAfterWide = await fetch(`${server.baseUrl}/api/matches/demo/predictions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${fanLate.token}`,
        },
        body: JSON.stringify({ innings: 1, over: 1, bucket: '6-10' }),
      });
      expect(lateAfterWide.status).toBe(409);

      // Complete Over 1 (total 6 runs: 1 wide + 1 no-ball + 4 off bat + 5 dots)
      await server.engine.stepOnce(makeDeliverySpec('NO_BALL', { runsOffBat: 0 }));
      await server.engine.stepOnce(makeDeliverySpec('FOUR'));
      for (let i = 0; i < 5; i++) {
        await server.engine.stepOnce(makeDeliverySpec('DOT'));
      }

      const settledEvent = await settledPromise;
      const lbEvent = await lbPromise;

      expect(settledEvent.over).toBe(1);
      expect(settledEvent.actualRuns).toBe(6);
      expect(settledEvent.actualBucket).toBe('6-10');
      expect(settledEvent.settlements).toHaveLength(3);

      // Fan A picked "6-10" (exact -> 10 pts), Fan B ("0-5" -> 3 pts), Fan C ("11+" -> 3 pts)
      expect(lbEvent.leaderboard[0]?.userId).toBe(fanA.user.id);
      expect(lbEvent.leaderboard[0]?.totalPoints).toBe(10);
      expect(lbEvent.leaderboard[0]?.correctPredictions).toBe(1);
      expect(lbEvent.leaderboard[0]?.accuracy).toBe(100);

      // Verify settlement idempotency: invoking settleCompletedOver again awards 0 extra points!
      const cycle1 = await prisma.matchCycle.findFirstOrThrow({
        where: { matchId: 'demo', cycleNumber: 1 },
      });
      const secondRun = await settleCompletedOver(prisma, {
        matchCycleId: cycle1.id,
        cycleNumber: 1,
        inningsNumber: 1,
        overNumber: 0,
      });
      expect(secondRun).toBeNull();
      const fanADb = await prisma.user.findUniqueOrThrow({ where: { id: fanA.user.id } });
      expect(fanADb.points).toBe(10);

      // Concurrent over-boundary race test on Over 2:
      // Race first ball of Over 2 against Fan A submitting prediction for Over 2!
      const [boundaryPredRes, over2Ball1] = await Promise.all([
        fetch(`${server.baseUrl}/api/matches/demo/predictions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${fanA.token}`,
          },
          body: JSON.stringify({ innings: 1, over: 2, bucket: '0-5' }),
        }),
        server.engine.stepOnce(makeDeliverySpec('DOT')),
      ]);
      expect(over2Ball1?.overNumber).toBe(1);
      // Must be strictly one of two valid serialized outcomes: 201 (beat ball 1) OR 409 (locked by ball 1)
      expect([201, 409]).toContain(boundaryPredRes.status);

      // Finish Over 2 (5 more dots -> Innings 1 ends on 6/0, target 7)
      for (let i = 0; i < 5; i++) {
        await server.engine.stepOnce(makeDeliverySpec('DOT'));
      }

      // If boundaryPredRes beat ball 1, verify it was cleanly settled (not left PENDING!)
      if (boundaryPredRes.status === 201) {
        const created = ((await boundaryPredRes.json()) as { prediction: PredictionRecord })
          .prediction;
        const settledRow = await prisma.prediction.findUniqueOrThrow({
          where: { id: created.id },
        });
        expect(settledRow.status).toBe('WON');
        expect(settledRow.pointsAwarded).toBe(10);
      }

      // Finish Innings 2 quickly by chasing target 7 in 2 balls (2 fours -> Cycle #1 COMPLETE)
      // First submit a prediction for Innings 2 Over 1 to prove incomplete over gets VOIDed cleanly!
      const voidCandidateRes = await fetch(`${server.baseUrl}/api/matches/demo/predictions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${fanC.token}`,
        },
        body: JSON.stringify({ innings: 2, over: 1, bucket: '0-5' }),
      });
      expect(voidCandidateRes.status).toBe(201);
      const voidCandidate = (
        (await voidCandidateRes.json()) as { prediction: PredictionRecord }
      ).prediction;

      await server.engine.stepOnce(makeDeliverySpec('FOUR'));
      await server.engine.stepOnce(makeDeliverySpec('FOUR')); // Target chased -> match complete!

      const voidedRow = await prisma.prediction.findUniqueOrThrow({
        where: { id: voidCandidate.id },
      });
      expect(voidedRow.status).toBe('VOID');
      expect(voidedRow.pointsAwarded).toBe(0);

      // Next ball loops into Cycle #2, Innings 1, Over 1 -> Fan A can predict Innings 1 Over 2 in Cycle #2 without conflict!
      const cycle2Ball1 = await server.engine.stepOnce(makeDeliverySpec('SINGLE'));
      expect(cycle2Ball1?.cycleNumber).toBe(2);

      const cycle2Pred = await fetch(`${server.baseUrl}/api/matches/demo/predictions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${fanA.token}`,
        },
        body: JSON.stringify({ innings: 1, over: 2, bucket: '6-10' }),
      });
      expect(cycle2Pred.status).toBe(201);

      // Verify REST leaderboard endpoint returns deterministic rankings
      const lbRes = await fetch(`${server.baseUrl}/api/matches/demo/leaderboard`);
      expect(lbRes.status).toBe(200);
      const lbJson = (await lbRes.json()) as {
        scope: string;
        leaderboard: LeaderboardEntry[];
      };
      expect(lbJson.scope).toBe('all_cycles');
      expect(lbJson.leaderboard[0]?.userId).toBe(fanA.user.id);
    } finally {
      ws.close();
    }
  });

  it('handles chat persistence across restarts, WebSocket delivery, auth enforcement, rolling 5/10s rate limit (429), preliminary moderation (422), and invalid payload rejection (400)', async () => {
    let fakeNow = 1_700_000_000_000;
    const chatLimiter = new RollingWindowRateLimiter(5, 10_000, () => fakeNow);

    const server1 = await startServer({
      prisma,
      config: {
        PORT: 0,
        DATABASE_URL: testDbUrl,
        JWT_SECRET: testJwtSecret,
        AUTH_RATE_LIMIT_MAX: 50,
      },
      autoStartEngine: false,
      useAdvisoryLock: false,
      chatRateLimiter: chatLimiter,
      moderationService: new DeterministicAbuseModerationService(),
    });

    // Unauthenticated POST rejected with 401
    const unauthChat = await fetch(`${server1.baseUrl}/api/matches/demo/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Hello!' }),
    });
    expect(unauthChat.status).toBe(401);

    const fan = await signupFan(server1.baseUrl, {
      name: 'Chat Fan',
      email: 'chatfan@example.com',
      password: 'password123',
    });

    // Empty / invalid payloads -> 400
    const emptyChat = await fetch(`${server1.baseUrl}/api/matches/demo/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${fan.token}`,
      },
      body: JSON.stringify({ text: '    ' }),
    });
    expect(emptyChat.status).toBe(400);

    const ws = new WebSocket(`${server1.wsBaseUrl}/ws?matchId=demo&since=0`);
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });

    const receivedWsChats: ChatMessageRecord[] = [];
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString()) as { type: string } & Partial<WsChatMessage>;
      if (msg.type === 'chat' && msg.message) {
        receivedWsChats.push(msg.message);
      }
    });

    // Abusive message -> HTTP 422, NOT persisted, NOT broadcast over WS
    const blockedRes = await fetch(`${server1.baseUrl}/api/matches/demo/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${fan.token}`,
      },
      body: JSON.stringify({ text: 'You are a fucking idiot' }),
    });
    expect(blockedRes.status).toBe(422);
    const blockedJson = (await blockedRes.json()) as {
      moderation: { isAiModerated: boolean; provider: string };
    };
    expect(blockedJson.moderation.isAiModerated).toBe(false);
    expect(blockedJson.moderation.provider).toBe('deterministic-filter-v1');
    expect(await prisma.chatMessage.count()).toBe(0);
    expect(receivedWsChats).toHaveLength(0);

    // Send 5 valid messages within 10s -> all 5 succeed (201) & arrive over WS
    for (let i = 1; i <= 5; i++) {
      fakeNow += 1000;
      const res = await fetch(`${server1.baseUrl}/api/matches/demo/chat`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${fan.token}`,
        },
        body: JSON.stringify({ text: `Live cheer #${i} — what a classic shot!` }),
      });
      expect(res.status).toBe(201);
    }

    // 6th message within rolling 10s window -> rejected with HTTP 429!
    fakeNow += 500;
    const sixthRes = await fetch(`${server1.baseUrl}/api/matches/demo/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${fan.token}`,
      },
      body: JSON.stringify({ text: 'Message 6 should be rate-limited' }),
    });
    expect(sixthRes.status).toBe(429);
    expect(sixthRes.headers.get('retry-after')).toBeTruthy();

    // Advance rolling clock past 10s since message #1 -> next message succeeds (201)
    fakeNow += 6000;
    const afterWindowRes = await fetch(`${server1.baseUrl}/api/matches/demo/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${fan.token}`,
      },
      body: JSON.stringify({ text: 'Message after rolling window recovered!' }),
    });
    expect(afterWindowRes.status).toBe(201);

    await new Promise((r) => setTimeout(r, 80));
    expect(receivedWsChats).toHaveLength(6);
    ws.close();

    // Shut down server #1 and restart server #2 -> verify chat messages persisted!
    await server1.close();

    server = await startServer({
      prisma,
      config: {
        PORT: 0,
        DATABASE_URL: testDbUrl,
        JWT_SECRET: testJwtSecret,
        AUTH_RATE_LIMIT_MAX: 50,
      },
      autoStartEngine: false,
      useAdvisoryLock: false,
    });

    const historyRes = await fetch(`${server.baseUrl}/api/matches/demo/chat?limit=50`);
    expect(historyRes.status).toBe(200);
    const historyJson = (await historyRes.json()) as { messages: ChatMessageRecord[] };
    expect(historyJson.messages).toHaveLength(6);
    expect(historyJson.messages[0]?.text).toBe('Live cheer #1 — what a classic shot!');
    expect(historyJson.messages[5]?.text).toBe('Message after rolling window recovered!');
  });
});
