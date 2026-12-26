import 'dotenv/config';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { Client } from 'pg';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type { AskMatchResponse, BallEvent, MatchSummary } from '../shared/src/types.js';
import { AskMatchPanel } from '../client/src/components/AskMatchPanel.js';
import {
  getSpeechRecognitionConstructor,
  isSpeechSynthesisSupported,
  mapSpeechErrorToMessage,
} from '../client/src/hooks/useVoiceInput.js';
import {
  formatCachedTimestamp,
  loadOfflineSnapshot,
  saveOfflineSnapshot,
} from '../client/src/lib/offlineCache.js';
import { validateNonFactualLeadIn } from '../server/src/ai/askMatchService.js';
import type { LlmGenerateOptions, LlmGenerateResult, LlmProvider } from '../server/src/ai/llmProvider.js';
import { createPrismaClient } from '../server/src/db/prisma.js';
import { makeDeliverySpec } from '../server/src/engine/cricketRules.js';
import { startServer, type RunningServer } from '../server/src/index.js';

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key: string) => map.get(key) ?? null,
    key: (index: number) => Array.from(map.keys())[index] ?? null,
    removeItem: (key: string) => {
      map.delete(key);
    },
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };
}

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

describe('Phase 4 Unit — PWA Assets, Offline Cache, Voice Fallback & Strengthened Grounding', () => {
  it('provides a valid PWA manifest, original PNG/SVG app icons, and non-auth-caching Service Worker', () => {
    const publicDir = path.resolve(process.cwd(), 'client', 'public');
    const manifestPath = path.join(publicDir, 'manifest.webmanifest');
    const swPath = path.join(publicDir, 'sw.js');

    expect(fs.existsSync(manifestPath)).toBe(true);
    expect(fs.existsSync(swPath)).toBe(true);

    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as {
      name: string;
      short_name: string;
      display: string;
      start_url: string;
      icons: Array<{ src: string; sizes: string; type: string }>;
    };

    expect(manifest.name).toContain('Krikbuzz Live');
    expect(manifest.display).toBe('standalone');
    expect(manifest.start_url).toBe('/');
    expect(manifest.icons.length).toBeGreaterThanOrEqual(2);

    for (const icon of manifest.icons) {
      const iconFsPath = path.join(publicDir, icon.src.replace(/^\//, ''));
      expect(fs.existsSync(iconFsPath)).toBe(true);
      expect(fs.statSync(iconFsPath).size).toBeGreaterThan(200);
    }

    const swSource = fs.readFileSync(swPath, 'utf-8');
    // Explicitly verifies sensitive auth routes, Authorization headers, and private predictions are excluded
    expect(swSource).toContain("'/api/auth'");
    expect(swSource).toContain("request.headers.has('Authorization')");
    expect(swSource).toContain("'/predictions/me'");
    expect(swSource).toContain("request.method !== 'GET'");
  });

  it('persists and loads timestamped offline scorecard snapshots safely', () => {
    const storage = createMemoryStorage();
    const cachedAt = '2026-12-26T13:15:00.000Z';

    const fakeMatch = {
      id: 'demo',
      title: 'Demo',
      format: 'T20',
      teamAName: 'Mumbai Mavericks',
      teamAShort: 'MUM',
      teamBName: 'Bengaluru Blazers',
      teamBShort: 'BLR',
      oversPerInnings: 20,
      status: 'LIVE',
      currentCycleNumber: 1,
      currentSeq: 42,
      scoreboard: {
        matchId: 'demo',
        cycleNumber: 1,
        innings: 1,
        battingTeam: 'Mumbai Mavericks',
        battingTeamShort: 'MUM',
        bowlingTeam: 'Bengaluru Blazers',
        bowlingTeamShort: 'BLR',
        runs: 64,
        wickets: 2,
        legalBalls: 42,
        overs: '7.0',
        maxOvers: 20,
        runRate: 9.14,
        extras: 2,
        fours: 6,
        sixes: 2,
        target: null,
        requiredRuns: null,
        remainingBalls: 78,
        requiredRunRate: null,
        firstInningsScore: null,
        striker: { name: 'R. Sharma', runs: 32, balls: 20, fours: 4, sixes: 1, strikeRate: 160 },
        nonStriker: { name: 'S. Yadav', runs: 22, balls: 15, fours: 2, sixes: 1, strikeRate: 146.67 },
        bowler: { name: 'M. Siraj', overs: '2.0', runsConceded: 18, wickets: 1, economy: 9 },
        matchStatus: 'LIVE',
        resultText: null,
        recentDeliveries: [],
      },
      recentBalls: [],
    } satisfies MatchSummary;

    saveOfflineSnapshot(
      {
        matchId: 'demo',
        match: fakeMatch,
        scoreboard: fakeMatch.scoreboard,
        balls: [],
        lastSeq: 42,
        cachedAt,
      },
      storage,
    );

    const loaded = loadOfflineSnapshot('demo', storage);
    expect(loaded).not.toBeNull();
    expect(loaded?.lastSeq).toBe(42);
    expect(loaded?.scoreboard.runs).toBe(64);
    expect(loaded?.cachedAt).toBe(cachedAt);
    expect(formatCachedTimestamp(cachedAt).length).toBeGreaterThan(5);

    // Corrupted storage does not throw
    storage.setItem('krikbuzz_offline_snapshot_v1_demo', '{not-json');
    expect(loadOfflineSnapshot('demo', storage)).toBeNull();
  });

  it('gracefully handles unsupported voice browsers, permission denials, and preserves text input', () => {
    // Unsupported browser environment (no SpeechRecognition / speechSynthesis)
    expect(getSpeechRecognitionConstructor({})).toBeNull();
    expect(isSpeechSynthesisSupported({})).toBe(false);

    // Permission denial & error mapping
    expect(mapSpeechErrorToMessage('not-allowed').toLowerCase()).toContain('permission');
    expect(mapSpeechErrorToMessage('no-speech').toLowerCase()).toContain('no speech');
    expect(mapSpeechErrorToMessage('audio-capture').toLowerCase()).toContain('microphone');
    expect(mapSpeechErrorToMessage('aborted')).toBe('');

    // Render AskMatchPanel in SSR/unsupported environment -> text input & suggested chips preserved!
    const html = renderToStaticMarkup(
      React.createElement(AskMatchPanel, {
        matchId: 'demo',
        scoreboard: {
          matchId: 'demo',
          cycleNumber: 1,
          innings: 1,
          battingTeam: 'Mumbai Mavericks',
          battingTeamShort: 'MUM',
          bowlingTeam: 'Bengaluru Blazers',
          bowlingTeamShort: 'BLR',
          runs: 40,
          wickets: 1,
          legalBalls: 24,
          overs: '4.0',
          maxOvers: 20,
          runRate: 10,
          extras: 1,
          fours: 4,
          sixes: 2,
          target: null,
          requiredRuns: null,
          remainingBalls: 96,
          requiredRunRate: null,
          firstInningsScore: null,
          striker: { name: 'R. Sharma', runs: 24, balls: 14, fours: 3, sixes: 1, strikeRate: 171.4 },
          nonStriker: { name: 'I. Kishan', runs: 15, balls: 10, fours: 1, sixes: 1, strikeRate: 150 },
          bowler: { name: 'M. Siraj', overs: '2.0', runsConceded: 16, wickets: 1, economy: 8 },
          matchStatus: 'LIVE',
          resultText: null,
          recentDeliveries: [],
        },
      }),
    );

    expect(html).toContain('id="ask-match-input"');
    expect(html).toContain('Who is the top scorer?');
    expect(html).toContain('Voice input unavailable in this browser');
  });

  it('blocks entity-swap and numeric claims inside LLM framing lead-ins', () => {
    const entities = ['R. Sharma', 'J. Bumrah', 'Mumbai Mavericks', 'Bengaluru Blazers'];
    // Valid clean non-numeric lead-in
    expect(validateNonFactualLeadIn('From the live scorecard', entities)).toBe(
      'From the live scorecard:',
    );
    // Rejects entity name swap (even without invalid numbers!)
    expect(validateNonFactualLeadIn('J. Bumrah leads the batting', entities)).toBeNull();
    // Rejects any digit
    expect(validateNonFactualLeadIn('Top 1 batter right now', entities)).toBeNull();
    // Rejects invented scene details
    expect(validateNonFactualLeadIn('As the crowd cheers wildly', entities)).toBeNull();
  });
});

describe('Phase 4 Integration — Strengthened Grounding, Readiness, No-Store Auth Headers & Offline Reconnect Replay', () => {
  const testDbUrl = deriveTestDatabaseUrl();
  const testJwtSecret = 'phase4-integration-jwt-secret-key-at-least-32-chars';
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

  it('serves /api/health/ready, sets no-store on auth routes, enforces server-rendered Ask grounding, and recovers missed balls after offline snapshot', async () => {
    // Adversarial mock LLM tries to swap the bowler's name onto the top scorer!
    const adversarialProvider: LlmProvider = {
      name: 'mock',
      model: 'mock-adversarial',
      isConfigured: true,
      async generate(_opts: LlmGenerateOptions): Promise<LlmGenerateResult> {
        return {
          text: JSON.stringify({ leadIn: 'M. Siraj is the top scorer with 6 runs' }),
          provider: 'mock',
          model: 'mock-adversarial',
          latencyMs: 5,
        };
      },
    };

    server = await startServer({
      prisma,
      config: { PORT: 0, DATABASE_URL: testDbUrl, JWT_SECRET: testJwtSecret },
      autoStartEngine: false,
      useAdvisoryLock: false,
      llmProvider: adversarialProvider,
      enableAiBackgroundWorkers: false,
    });

    // 1. Exact /api/health preserved + /api/health/ready operational check
    const healthRes = await fetch(`${server.baseUrl}/api/health`);
    expect(healthRes.status).toBe(200);
    expect(await healthRes.json()).toEqual({ status: 'ok' });
    expect(healthRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(healthRes.headers.get('permissions-policy')).toContain('microphone=(self)');

    const readyRes = await fetch(`${server.baseUrl}/api/health/ready`);
    expect(readyRes.status).toBe(200);
    const readyJson = (await readyRes.json()) as { status: string; database: string };
    expect(readyJson.status).toBe('ready');
    expect(readyJson.database).toBe('connected');

    // 2. Auth endpoints explicitly send Cache-Control: no-store, private
    const signupRes = await fetch(`${server.baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Offline Tester',
        email: 'offline@example.com',
        password: 'strongpassword123',
      }),
    });
    expect(signupRes.status).toBe(201);
    expect(signupRes.headers.get('cache-control')).toContain('no-store');

    // 3. Generate balls 1..3, save offline snapshot at seq=3, go "offline" while balls 4..6 occur
    await server.engine.stepOnce(makeDeliverySpec('SIX')); // seq 1: R. Sharma 6(1)
    await server.engine.stepOnce(makeDeliverySpec('FOUR')); // seq 2: R. Sharma 10(2)
    await server.engine.stepOnce(makeDeliverySpec('DOT')); // seq 3

    // Verify adversarial entity-swap LLM is blocked and server-rendered verified fact is returned
    const askRes = await fetch(`${server.baseUrl}/api/matches/demo/ask`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: 'Who is the top scorer?' }),
    });
    expect(askRes.status).toBe(200);
    const askJson = (await askRes.json()) as AskMatchResponse;
    expect(askJson.groundingMode).toBe('server-rendered-facts');
    expect(askJson.isFallback).toBe(true);
    expect(askJson.answer).toContain('R. Sharma');
    expect(askJson.answer).not.toContain('M. Siraj is the top scorer');
    expect(askJson.claims && askJson.claims.length).toBeGreaterThan(0);

    // Save cached offline snapshot at seq=3
    const snapRes = await fetch(`${server.baseUrl}/api/matches/demo`);
    const { match: snapMatch } = (await snapRes.json()) as { match: MatchSummary };
    const storage = createMemoryStorage();
    saveOfflineSnapshot(
      {
        matchId: 'demo',
        match: snapMatch,
        scoreboard: snapMatch.scoreboard,
        balls: snapMatch.recentBalls,
        lastSeq: snapMatch.currentSeq,
        cachedAt: new Date().toISOString(),
      },
      storage,
    );

    // Balls 4, 5, 6 happen while client is offline!
    await server.engine.stepOnce(makeDeliverySpec('SINGLE')); // seq 4
    await server.engine.stepOnce(makeDeliverySpec('DOUBLE')); // seq 5
    await server.engine.stepOnce(makeDeliverySpec('FOUR')); // seq 6

    // Client comes back online, loads cached lastSeq=3, reconnects via /ws?matchId=demo&since=3
    const cached = loadOfflineSnapshot('demo', storage);
    expect(cached?.lastSeq).toBe(3);

    const recoveredSeqs = await new Promise<number[]>((resolve, reject) => {
      const ws = new WebSocket(`${server!.wsBaseUrl}/ws?matchId=demo&since=${cached!.lastSeq}`);
      const seqs: number[] = [];
      const timer = setTimeout(() => {
        ws.close();
        reject(new Error(`Timeout waiting for offline recovery; got ${seqs.join(',')}`));
      }, 6000);

      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString()) as { type: string } & BallEvent;
        if (msg.type === 'ball') {
          seqs.push(msg.seq);
          if (seqs.length >= 4) {
            clearTimeout(timer);
            ws.close();
            resolve(seqs);
          }
        }
      });

      ws.once('open', () => {
        setTimeout(() => {
          void server!.engine.stepOnce(makeDeliverySpec('SIX')); // live seq 7 after reconnect
        }, 120);
      });
    });

    // Exact missed deliveries [4, 5, 6] + live [7] recovered seamlessly with zero gaps or duplicates!
    expect(recoveredSeqs).toEqual([4, 5, 6, 7]);
  });
});
