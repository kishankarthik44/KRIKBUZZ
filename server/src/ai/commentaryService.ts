import type { AICommentary, Ball, PrismaClient } from '@prisma/client';
import { z } from 'zod';
import type {
  AiCommentaryPayload,
  AiCommentaryStatus,
  BallEvent,
  WsCommentaryMessage,
} from '../../../shared/src/types.js';
import {
  extractJsonObject,
  LlmProviderError,
  type ResilientLlmClient,
} from './llmProvider.js';

export interface CommentaryBroadcaster {
  publishMatchEvent?: (matchId: string, event: WsCommentaryMessage) => void;
}

export interface CommentaryServiceOptions {
  prisma: PrismaClient;
  llmClient: ResilientLlmClient;
  broadcaster: CommentaryBroadcaster;
  maxQueueSize?: number;
  batchSize?: number;
  batchWindowMs?: number;
  cacheEnabled?: boolean;
  maxCacheEntries?: number;
  timeoutMs?: number;
}

interface CommentaryJob {
  ballId: string;
  matchId: string;
  seq: number;
  over: string;
  overNumber: number;
  innings: number;
  outcome: string;
  runsOffBat: number;
  extras: number;
  totalRuns: number;
  extraType: string | null;
  isWicket: boolean;
  wicketType: string | null;
  dismissedBatsman: string | null;
  batsman: string;
  bowler: string;
  battingTeamShort: string;
  runs: number;
  wickets: number;
  target: number | null;
  resultText: string | null;
  deterministicFallback: string;
}

interface CacheEntry {
  content: string;
  provider: string;
  model: string;
}

const PROMPT_VERSION = 'ball-v1';

const batchCommentarySchema = z.object({
  items: z.array(
    z.object({
      seq: z.number().int(),
      line: z.string().trim().min(5).max(240),
    }),
  ),
});

export function serializeAiCommentary(row: AICommentary): AiCommentaryPayload {
  return {
    seq: row.seq,
    ballId: row.ballId,
    content: row.content,
    status: row.status as AiCommentaryStatus,
    isFallback: row.isFallback,
    cacheHit: row.cacheHit,
    provider: row.provider,
    model: row.model,
    latencyMs: row.latencyMs,
    errorReason: row.errorReason,
    createdAt: row.createdAt.toISOString(),
  };
}

function getOverPhase(overNumber: number): 'powerplay' | 'middle' | 'death' {
  if (overNumber < 6) return 'powerplay';
  if (overNumber < 15) return 'middle';
  return 'death';
}

function buildFactCacheKey(job: CommentaryJob): string | null {
  // Never cache innings-ending or match-ending deliveries so result context stays unique.
  if (job.resultText) return null;
  return [
    job.bowler,
    job.batsman,
    job.outcome,
    job.wicketType ?? '-',
    job.runsOffBat,
    job.extras,
    getOverPhase(job.overNumber),
  ].join('|');
}

function sanitizeSingleLine(raw: string): string {
  return raw
    .replace(/[\r\n]+/g, ' ')
    .replace(/^["'`]+|["'`]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Validates that generated commentary is concise, single-line, and does not
 * introduce obviously invented scene details (weather, crowd, stadium pitch).
 */
function isGroundedCommentaryLine(line: string, job: CommentaryJob): boolean {
  if (line.length < 8 || line.length > 240) {
    return false;
  }
  const forbiddenHallucinationPatterns =
    /\b(rain|drizzle|sunshine|humidity|crowd erupts|roaring crowd|packed stadium|umpire raises|standing ovation|spectators|weather|dew factor)\b/i;
  if (forbiddenHallucinationPatterns.test(line)) {
    return false;
  }

  // Must reference either the bowler surname, batsman surname, or exact outcome keyword.
  const bowlerLast = job.bowler.split(' ').pop()?.toLowerCase() ?? '';
  const batsmanLast = job.batsman.split(' ').pop()?.toLowerCase() ?? '';
  const lower = line.toLowerCase();
  return (
    (bowlerLast.length > 1 && lower.includes(bowlerLast)) ||
    (batsmanLast.length > 1 && lower.includes(batsmanLast))
  );
}

function buildDeterministicFallbackLine(job: CommentaryJob): string {
  return job.deterministicFallback;
}

function jobFromBallEvent(event: BallEvent): CommentaryJob | null {
  if (!event.ballId) return null;
  return {
    ballId: event.ballId,
    matchId: event.matchId,
    seq: event.seq,
    over: event.over,
    overNumber: event.overNumber,
    innings: event.innings,
    outcome: event.outcome,
    runsOffBat: event.runsOffBat,
    extras: event.extras,
    totalRuns: event.totalRuns,
    extraType: event.extraType,
    isWicket: event.isWicket,
    wicketType: event.wicketType,
    dismissedBatsman: event.dismissedBatsman,
    batsman: event.batsman,
    bowler: event.bowler,
    battingTeamShort: event.scoreboard.battingTeamShort,
    runs: event.scoreboard.runs,
    wickets: event.scoreboard.wickets,
    target: event.scoreboard.target,
    resultText: event.scoreboard.resultText,
    deterministicFallback: event.commentary,
  };
}

function jobFromBallRow(row: Ball): CommentaryJob {
  const snap = row.scoreboardSnapshot as {
    battingTeamShort?: string;
    runs?: number;
    wickets?: number;
    target?: number | null;
    resultText?: string | null;
  };
  return {
    ballId: row.id,
    matchId: row.matchId,
    seq: row.seq,
    over: row.overLabel,
    overNumber: row.overNumber,
    innings: row.inningsNumber,
    outcome: row.outcome,
    runsOffBat: row.runsOffBat,
    extras: row.extras,
    totalRuns: row.totalRuns,
    extraType: row.extraType,
    isWicket: row.isWicket,
    wicketType: row.wicketType,
    dismissedBatsman: row.dismissedBatsman,
    batsman: row.batsman,
    bowler: row.bowler,
    battingTeamShort: snap.battingTeamShort ?? 'TEAM',
    runs: snap.runs ?? 0,
    wickets: snap.wickets ?? 0,
    target: snap.target ?? null,
    resultText: snap.resultText ?? null,
    deterministicFallback: row.commentary,
  };
}

export class AiCommentaryService {
  private readonly prisma: PrismaClient;
  private readonly llmClient: ResilientLlmClient;
  private readonly broadcaster: CommentaryBroadcaster;
  private readonly maxQueueSize: number;
  private readonly batchSize: number;
  private readonly batchWindowMs: number;
  private readonly cacheEnabled: boolean;
  private readonly maxCacheEntries: number;
  private readonly timeoutMs: number;

  private readonly queue: CommentaryJob[] = [];
  private readonly trackedBallIds = new Set<string>();
  private readonly factCache = new Map<string, CacheEntry>();

  private draining = false;
  private drainPromise: Promise<void> | null = null;
  private batchTimer: NodeJS.Timeout | null = null;
  private stopped = false;

  constructor(options: CommentaryServiceOptions) {
    this.prisma = options.prisma;
    this.llmClient = options.llmClient;
    this.broadcaster = options.broadcaster;
    this.maxQueueSize = options.maxQueueSize ?? 50;
    this.batchSize = options.batchSize ?? 3;
    this.batchWindowMs = options.batchWindowMs ?? 400;
    this.cacheEnabled = options.cacheEnabled ?? true;
    this.maxCacheEntries = options.maxCacheEntries ?? 2000;
    this.timeoutMs = options.timeoutMs ?? 8000;
  }

  getQueueDepth(): number {
    return this.queue.length;
  }

  getCacheSize(): number {
    return this.factCache.size;
  }

  enqueueBallEvent(event: BallEvent): void {
    const job = jobFromBallEvent(event);
    if (!job) return;
    this.enqueueJob(job);
  }

  private enqueueJob(job: CommentaryJob): void {
    if (this.stopped) return;
    if (this.trackedBallIds.has(job.ballId)) {
      return;
    }

    // Bounded queue guard: evict oldest pending job to deterministic fallback if queue hits cap.
    if (this.queue.length >= this.maxQueueSize) {
      const overflow = this.queue.shift();
      if (overflow) {
        void this.persistAndBroadcastFallback(overflow, 'Queue capacity exceeded');
      }
    }

    this.trackedBallIds.add(job.ballId);
    this.queue.push(job);
    this.scheduleDrain();
  }

  /**
   * Warms the exact-matchup fact cache from persisted non-fallback AI commentary
   * rows in PostgreSQL so restarts immediately benefit from prior generations.
   */
  async warmFactCache(matchId: string, limit = 500): Promise<number> {
    if (this.stopped || !this.cacheEnabled) return 0;

    const rows = await this.prisma.aICommentary.findMany({
      where: {
        matchId,
        status: 'COMPLETED',
        isFallback: false,
      },
      include: { ball: true },
      orderBy: { seq: 'desc' },
      take: limit,
    });

    let loaded = 0;
    for (const row of rows) {
      if (!row.ball || !row.provider || !row.model) continue;
      const job = jobFromBallRow(row.ball);
      if (this.putCache(job, { content: row.content, provider: row.provider, model: row.model })) {
        loaded += 1;
      }
    }
    return loaded;
  }

  /**
   * Recovers any recent balls (or rows marked PENDING) missing finalized commentary
   * after a server restart. Bounded to the most recent 25 deliveries so restart recovery
   * stays fast and never creates an unbounded backlog.
   */
  async recoverPending(matchId: string, limit = 25): Promise<number> {
    if (this.stopped) return 0;

    await this.warmFactCache(matchId).catch(() => 0);

    const recentBalls = await this.prisma.ball.findMany({
      where: {
        matchId,
        OR: [{ aiCommentary: null }, { aiCommentary: { status: 'PENDING' } }],
      },
      orderBy: { seq: 'desc' },
      take: limit,
    });

    const ordered = recentBalls.reverse();
    for (const row of ordered) {
      this.enqueueJob(jobFromBallRow(row));
    }
    return ordered.length;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.batchTimer) {
      clearTimeout(this.batchTimer);
      this.batchTimer = null;
    }
    this.queue.length = 0;
    if (this.drainPromise) {
      await this.drainPromise.catch(() => undefined);
    }
  }

  private scheduleDrain(): void {
    if (this.stopped || this.draining || this.queue.length === 0) {
      return;
    }

    if (this.batchWindowMs <= 0 || this.queue.length >= this.batchSize) {
      if (this.batchTimer) {
        clearTimeout(this.batchTimer);
        this.batchTimer = null;
      }
      setImmediate(() => {
        void this.drainLoop();
      });
      return;
    }

    if (!this.batchTimer) {
      this.batchTimer = setTimeout(() => {
        this.batchTimer = null;
        void this.drainLoop();
      }, this.batchWindowMs);
      this.batchTimer.unref();
    }
  }

  private async drainLoop(): Promise<void> {
    if (this.draining || this.stopped) return;
    this.draining = true;

    const run = async (): Promise<void> => {
      try {
        while (!this.stopped && this.queue.length > 0) {
          const batch = this.queue.splice(0, this.batchSize);
          try {
            await this.processBatch(batch);
          } catch (error) {
            if (!this.stopped) {
              console.error('[AiCommentaryService] Batch processing error:', error);
            }
          }
        }
      } finally {
        this.draining = false;
        this.drainPromise = null;
        if (!this.stopped && this.queue.length > 0) {
          this.scheduleDrain();
        }
      }
    };

    this.drainPromise = run();
    await this.drainPromise;
  }

  private async processBatch(jobs: CommentaryJob[]): Promise<void> {
    if (jobs.length === 0) return;

    const uncachedJobs: CommentaryJob[] = [];

    for (const job of jobs) {
      // Idempotency check in PostgreSQL: never regenerate already finalized commentary.
      const existing = await this.prisma.aICommentary.findUnique({
        where: { ballId: job.ballId },
      });
      if (existing && (existing.status === 'COMPLETED' || existing.status === 'FALLBACK')) {
        this.trackedBallIds.delete(job.ballId);
        continue;
      }

      // Check exact-matchup fact cache before spending an LLM request.
      const cacheKey = this.cacheEnabled ? buildFactCacheKey(job) : null;
      if (cacheKey) {
        const cached = this.factCache.get(cacheKey);
        if (cached) {
          await this.persistAndBroadcast(job, {
            content: cached.content,
            status: 'COMPLETED',
            isFallback: false,
            cacheHit: true,
            provider: cached.provider,
            model: cached.model,
            latencyMs: 0,
            errorReason: null,
          });
          continue;
        }
      }

      uncachedJobs.push(job);
    }

    if (uncachedJobs.length === 0) {
      return;
    }

    // If provider is not configured, immediately persist transparent deterministic fallbacks.
    if (!this.llmClient.isConfigured) {
      for (const job of uncachedJobs) {
        await this.persistAndBroadcastFallback(job, 'LLM provider not configured');
      }
      return;
    }

    if (uncachedJobs.length === 1) {
      await this.generateSingle(uncachedJobs[0]!);
      return;
    }

    await this.generateBatch(uncachedJobs);
  }

  private async generateSingle(job: CommentaryJob): Promise<void> {
    const isMilestoneBall = Boolean(job.resultText);
    const factPayload = {
      overPhase: getOverPhase(job.overNumber),
      bowler: job.bowler,
      batsman: job.batsman,
      outcome: job.outcome,
      runsOffBat: job.runsOffBat,
      extras: job.extras,
      totalRuns: job.totalRuns,
      extraType: job.extraType,
      isWicket: job.isWicket,
      wicketType: job.wicketType,
      dismissedBatsman: job.dismissedBatsman,
      ...(isMilestoneBall
        ? {
            score: `${job.battingTeamShort} ${job.runs}/${job.wickets}`,
            target: job.target,
            resultText: job.resultText,
          }
        : {}),
    };

    try {
      const result = await this.llmClient.generate({
        systemPrompt: isMilestoneBall
          ? 'You are a concise cricket broadcast commentator. Write ONE crisp single-line commentary sentence (max 22 words) using ONLY the supplied JSON delivery facts. Never invent crowd reactions, weather, fielding positions, pitch conditions, or statistics not present in the JSON.'
          : 'You are a concise cricket broadcast commentator. Write ONE crisp single-line commentary sentence (max 22 words) naming the bowler, batter, and exact delivery outcome using ONLY the supplied JSON facts. Do NOT include over numbers or team score totals. Never invent crowd reactions, weather, fielding positions, or pitch details.',
        userPrompt: `Delivery facts JSON:\n${JSON.stringify(factPayload)}`,
        temperature: 0.25,
        maxTokens: 90,
        timeoutMs: this.timeoutMs,
        respectCooldown: true,
      });

      const line = sanitizeSingleLine(result.text);
      if (!isGroundedCommentaryLine(line, job)) {
        await this.persistAndBroadcastFallback(job, 'Generated line failed grounding check');
        return;
      }

      this.putCache(job, { content: line, provider: result.provider, model: result.model });

      await this.persistAndBroadcast(job, {
        content: line,
        status: 'COMPLETED',
        isFallback: false,
        cacheHit: false,
        provider: result.provider,
        model: result.model,
        latencyMs: result.latencyMs,
        errorReason: null,
      });
    } catch (err) {
      const reason =
        err instanceof LlmProviderError ? `${err.code}: ${err.message}` : 'Provider request failed';
      await this.persistAndBroadcastFallback(job, reason);
    }
  }

  private async generateBatch(jobs: CommentaryJob[]): Promise<void> {
    const payload = jobs.map((job) => ({
      seq: job.seq,
      overPhase: getOverPhase(job.overNumber),
      bowler: job.bowler,
      batsman: job.batsman,
      outcome: job.outcome,
      runsOffBat: job.runsOffBat,
      extras: job.extras,
      totalRuns: job.totalRuns,
      extraType: job.extraType,
      isWicket: job.isWicket,
      wicketType: job.wicketType,
      dismissedBatsman: job.dismissedBatsman,
      ...(job.resultText
        ? {
            score: `${job.battingTeamShort} ${job.runs}/${job.wickets}`,
            resultText: job.resultText,
          }
        : {}),
    }));

    try {
      const result = await this.llmClient.generate({
        systemPrompt:
          'You are a concise cricket broadcast commentator. For each delivery in the JSON array, write ONE crisp line (max 22 words) naming the bowler, batter, and exact outcome using ONLY the provided facts. Unless resultText is provided, do NOT mention over numbers or team score totals. Never invent crowd reactions, weather, fielding positions, or pitch details. Return strict JSON: {"items":[{"seq":number,"line":string}]} matching every seq.',
        userPrompt: `Deliveries:\n${JSON.stringify(payload)}`,
        temperature: 0.25,
        maxTokens: Math.min(600, jobs.length * 95),
        jsonMode: true,
        timeoutMs: this.timeoutMs,
        respectCooldown: true,
      });

      const parsedJson = extractJsonObject(result.text);
      const parsed = batchCommentarySchema.safeParse(parsedJson);
      if (!parsed.success) {
        for (const job of jobs) {
          await this.persistAndBroadcastFallback(job, 'Invalid batch JSON output from provider');
        }
        return;
      }

      const bySeq = new Map<number, string>();
      for (const item of parsed.data.items) {
        bySeq.set(item.seq, sanitizeSingleLine(item.line));
      }

      for (const job of jobs) {
        const line = bySeq.get(job.seq);
        if (!line || !isGroundedCommentaryLine(line, job)) {
          await this.persistAndBroadcastFallback(job, 'Batch item missing or failed grounding check');
          continue;
        }

        this.putCache(job, { content: line, provider: result.provider, model: result.model });

        await this.persistAndBroadcast(job, {
          content: line,
          status: 'COMPLETED',
          isFallback: false,
          cacheHit: false,
          provider: result.provider,
          model: result.model,
          latencyMs: result.latencyMs,
          errorReason: null,
        });
      }
    } catch (err) {
      const reason =
        err instanceof LlmProviderError ? `${err.code}: ${err.message}` : 'Batch provider failure';
      for (const job of jobs) {
        await this.persistAndBroadcastFallback(job, reason);
      }
    }
  }

  private putCache(job: CommentaryJob, entry: CacheEntry): boolean {
    if (!this.cacheEnabled) return false;
    // Never cache lines containing exact team scores (e.g. 122/3) or over numbers (e.g. 14.3)
    // so cached commentary stays 100% factually valid across future balls.
    if (/\b\d+\/\d+\b|\b\d+\.\d\b/.test(entry.content)) {
      return false;
    }
    const key = buildFactCacheKey(job);
    if (!key) return false;
    if (this.factCache.size >= this.maxCacheEntries) {
      const oldestKey = this.factCache.keys().next().value;
      if (oldestKey) this.factCache.delete(oldestKey);
    }
    this.factCache.set(key, entry);
    return true;
  }

  private async persistAndBroadcastFallback(job: CommentaryJob, reason: string): Promise<void> {
    await this.persistAndBroadcast(job, {
      content: buildDeterministicFallbackLine(job),
      status: 'FALLBACK',
      isFallback: true,
      cacheHit: false,
      provider: 'fallback',
      model: 'deterministic-v1',
      latencyMs: 0,
      errorReason: reason.slice(0, 200),
    });
  }

  private async persistAndBroadcast(
    job: CommentaryJob,
    data: {
      content: string;
      status: AiCommentaryStatus;
      isFallback: boolean;
      cacheHit: boolean;
      provider: string;
      model: string;
      latencyMs: number;
      errorReason: string | null;
    },
  ): Promise<void> {
    if (this.stopped) {
      this.trackedBallIds.delete(job.ballId);
      return;
    }
    try {
      const saved = await this.prisma.aICommentary.upsert({
        where: { ballId: job.ballId },
        create: {
          matchId: job.matchId,
          ballId: job.ballId,
          seq: job.seq,
          content: data.content,
          status: data.status,
          isFallback: data.isFallback,
          cacheHit: data.cacheHit,
          provider: data.provider,
          model: data.model,
          promptVersion: PROMPT_VERSION,
          latencyMs: data.latencyMs,
          errorReason: data.errorReason,
        },
        update: {
          content: data.content,
          status: data.status,
          isFallback: data.isFallback,
          cacheHit: data.cacheHit,
          provider: data.provider,
          model: data.model,
          promptVersion: PROMPT_VERSION,
          latencyMs: data.latencyMs,
          errorReason: data.errorReason,
        },
      });

      const payload = serializeAiCommentary(saved);
      this.broadcaster.publishMatchEvent?.(job.matchId, {
        type: 'commentary',
        matchId: job.matchId,
        seq: job.seq,
        ballId: job.ballId,
        commentary: payload,
        timestamp: new Date().toISOString(),
      });
    } catch (error) {
      console.error('[AiCommentaryService] Failed to persist commentary:', error);
    } finally {
      this.trackedBallIds.delete(job.ballId);
    }
  }
}
