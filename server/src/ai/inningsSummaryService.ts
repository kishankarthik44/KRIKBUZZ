import type { InningsSummary, Prisma, PrismaClient } from '@prisma/client';
import { z } from 'zod';
import type {
  BatterStats,
  BowlerStats,
  InningsSummaryRecord,
  WsInningsSummaryMessage,
} from '../../../shared/src/types.js';
import { extractJsonObject, type ResilientLlmClient } from './llmProvider.js';
import { validateNonFactualLeadIn } from './askMatchService.js';

export interface InningsSummaryBroadcaster {
  publishMatchEvent?: (matchId: string, event: WsInningsSummaryMessage) => void;
}

const llmHighlightLabelsSchema = z.object({
  labels: z
    .array(z.string().trim().min(3).max(36))
    .length(3, 'Innings summary must contain exactly 3 headline labels'),
});

export function serializeInningsSummary(
  row: InningsSummary & { matchCycle?: { cycleNumber: number } },
  cycleNumberOverride?: number,
): InningsSummaryRecord {
  const rawHighlights = Array.isArray(row.highlights)
    ? (row.highlights.filter((h): h is string => typeof h === 'string') as string[])
    : [];

  return {
    id: row.id,
    matchId: row.matchId,
    matchCycleId: row.matchCycleId,
    cycleNumber: cycleNumberOverride ?? row.matchCycle?.cycleNumber ?? 1,
    inningsId: row.inningsId,
    inningsNumber: row.inningsNumber,
    battingTeam: row.battingTeam,
    bowlingTeam: row.bowlingTeam,
    totalRuns: row.totalRuns,
    totalWickets: row.totalWickets,
    legalBalls: row.legalBalls,
    overs: row.overs,
    runRate: row.runRate,
    fours: row.fours,
    sixes: row.sixes,
    extras: row.extras,
    topScorer: row.topScorer,
    topScorerRuns: row.topScorerRuns,
    bestBowler: row.bestBowler,
    bestBowlerFigures: row.bestBowlerFigures,
    highlights: rawHighlights,
    aiSummary: row.aiSummary,
    aiStatus: (row.aiStatus as 'PENDING' | 'COMPLETED' | 'FALLBACK') ?? 'PENDING',
    aiProvider: row.aiProvider,
    aiModel: row.aiModel,
    isFallback: row.isFallback,
    createdAt: row.createdAt.toISOString(),
  };
}

export function buildDeterministicHighlights(summary: {
  inningsNumber: number;
  battingTeam: string;
  bowlingTeam: string;
  totalRuns: number;
  totalWickets: number;
  overs: string;
  runRate: number;
  fours: number;
  sixes: number;
  extras: number;
  topScorer: string | null;
  topScorerRuns: number | null;
  bestBowler: string | null;
  bestBowlerFigures: string | null;
}): [string, string, string] {
  const h1 = `${summary.battingTeam} posted ${summary.totalRuns}/${summary.totalWickets} in ${summary.overs} overs at a run rate of ${summary.runRate.toFixed(2)} against ${summary.bowlingTeam}.`;

  const h2 =
    summary.topScorer && summary.topScorerRuns !== null
      ? `${summary.topScorer} led the batting with ${summary.topScorerRuns} runs, as the innings featured ${summary.fours} fours, ${summary.sixes} sixes, and ${summary.extras} extras.`
      : `The innings produced ${summary.fours} fours, ${summary.sixes} sixes, and ${summary.extras} extras across ${summary.overs} overs.`;

  const h3 =
    summary.bestBowler && summary.bestBowlerFigures
      ? `${summary.bestBowler} topped the ${summary.bowlingTeam} bowling chart with figures of ${summary.bestBowlerFigures}.`
      : `${summary.bowlingTeam} claimed ${summary.totalWickets} wickets while conceding ${summary.totalRuns} runs.`;

  return [h1, h2, h3];
}

export class InningsSummaryService {
  private readonly inFlightIds = new Set<string>();
  private readonly inFlightPromises = new Set<Promise<unknown>>();
  private stopped = false;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly llmClient: ResilientLlmClient,
    private readonly broadcaster: InningsSummaryBroadcaster,
    private readonly timeoutMs = 8000,
  ) {}

  /**
   * Generates and persists exactly 3 grounded highlights for a completed innings
   * asynchronously without ever blocking the next innings. Idempotent: never
   * creates duplicate summaries or re-generates already finalized summaries.
   */
  async stop(): Promise<void> {
    this.stopped = true;
    await Promise.allSettled(Array.from(this.inFlightPromises));
  }

  async generateForSummaryId(summaryId: string): Promise<InningsSummaryRecord | null> {
    if (this.stopped || this.inFlightIds.has(summaryId)) {
      return null;
    }
    this.inFlightIds.add(summaryId);

    const task = this.executeGenerateForSummaryId(summaryId);
    this.inFlightPromises.add(task);
    try {
      return await task;
    } finally {
      this.inFlightPromises.delete(task);
      this.inFlightIds.delete(summaryId);
    }
  }

  private async executeGenerateForSummaryId(summaryId: string): Promise<InningsSummaryRecord | null> {
    try {
      const existing = await this.prisma.inningsSummary.findUnique({
        where: { id: summaryId },
        include: {
          matchCycle: { select: { cycleNumber: true } },
          innings: { select: { battersState: true, bowlersState: true } },
        },
      });

      if (!existing) {
        return null;
      }

      // Already finalized with 3 highlights -> idempotent no-op.
      if (
        (existing.aiStatus === 'COMPLETED' || existing.aiStatus === 'FALLBACK') &&
        Array.isArray(existing.highlights) &&
        existing.highlights.length === 3
      ) {
        return serializeInningsSummary(existing);
      }

      const batters = (existing.innings.battersState as unknown as BatterStats[]) ?? [];
      const bowlers = (existing.innings.bowlersState as unknown as BowlerStats[]) ?? [];
      const topBatter = [...batters]
        .filter((b) => b.balls > 0 || b.runs > 0)
        .sort((a, b) => b.runs - a.runs || a.balls - b.balls)[0];
      const topBowler = [...bowlers]
        .filter((b) => b.legalBalls > 0 || b.runsConceded > 0)
        .sort((a, b) => b.wickets - a.wickets || a.runsConceded - b.runsConceded)[0];

      const verifiedFacts: Record<string, string | number | boolean | null> = {
        inningsNumber: existing.inningsNumber,
        battingTeam: existing.battingTeam,
        bowlingTeam: existing.bowlingTeam,
        totalRuns: existing.totalRuns,
        totalWickets: existing.totalWickets,
        legalBalls: existing.legalBalls,
        overs: existing.overs,
        runRate: existing.runRate,
        fours: existing.fours,
        sixes: existing.sixes,
        extras: existing.extras,
        topScorer: existing.topScorer,
        topScorerRuns: existing.topScorerRuns,
        topScorerBalls: topBatter?.balls ?? null,
        bestBowler: existing.bestBowler,
        bestBowlerFigures: existing.bestBowlerFigures,
        bestBowlerWickets: topBowler?.wickets ?? null,
        bestBowlerRunsConceded: topBowler?.runsConceded ?? null,
      };

      const deterministicFacts = buildDeterministicHighlights(existing);
      let highlights: string[] = [...deterministicFacts];
      let aiStatus: 'COMPLETED' | 'FALLBACK' = 'FALLBACK';
      let aiProvider = 'fallback';
      let aiModel = 'deterministic-v1';
      let isFallback = true;

      // Strengthened Grounding: Every statistical claim, player name, and figure is
      // server-rendered from validated PostgreSQL stats. The LLM supplies only 3 short,
      // non-numeric editorial labels (validated to contain zero digits or entity swaps).
      if (this.llmClient.isConfigured) {
        const forbiddenEntities = [
          existing.battingTeam,
          existing.bowlingTeam,
          ...batters.map((b) => b.name),
          ...bowlers.map((b) => b.name),
        ];

        try {
          const result = await this.llmClient.generate({
            systemPrompt:
              'You are a cricket broadcast editor. Provide EXACTLY 3 short 2-4 word non-numeric headline labels for these three innings highlights (1: team total, 2: top batting effort, 3: bowling effort). Do NOT include any numbers, player names, team names, or invented details. Return strict JSON: {"labels":["...","...","..."]}.',
            userPrompt: `Verified Innings Stats:\n${JSON.stringify(verifiedFacts)}`,
            temperature: 0.2,
            maxTokens: 90,
            jsonMode: true,
            timeoutMs: this.timeoutMs,
          });

          const parsed = llmHighlightLabelsSchema.safeParse(extractJsonObject(result.text));
          if (parsed.success) {
            const safeLabels = parsed.data.labels.map((label) =>
              validateNonFactualLeadIn(label, forbiddenEntities),
            );
            if (safeLabels.every((l): l is string => l !== null)) {
              highlights = deterministicFacts.map((factSentence, idx) => {
                const prefix = safeLabels[idx]!.replace(/[:.]+$/, '');
                return `${prefix} — ${factSentence}`;
              });
              aiStatus = 'COMPLETED';
              aiProvider = result.provider;
              aiModel = result.model;
              isFallback = false;
            }
          }
        } catch {
          // Fall back cleanly to deterministic verified highlights.
        }
      }

      // Atomic conditional update prevents duplicate overwriting if two workers raced.
      await this.prisma.inningsSummary.updateMany({
        where: {
          id: existing.id,
          aiStatus: 'PENDING',
        },
        data: {
          highlights: highlights as unknown as Prisma.InputJsonValue,
          aiSummary: highlights.join(' '),
          aiStatus,
          aiProvider,
          aiModel,
          isFallback,
        },
      });

      const refreshed = await this.prisma.inningsSummary.findUnique({
        where: { id: existing.id },
        include: { matchCycle: { select: { cycleNumber: true } } },
      });

      if (!refreshed) return null;

      const serialized = serializeInningsSummary(refreshed);
      this.broadcaster.publishMatchEvent?.(refreshed.matchId, {
        type: 'innings_summary',
        matchId: refreshed.matchId,
        summary: serialized,
        timestamp: new Date().toISOString(),
      });

      return serialized;
    } catch (error) {
      if (!this.stopped) {
        console.error('[InningsSummaryService] Summary generation failed:', error);
      }
      return null;
    }
  }

  async recoverPendingSummaries(matchId: string, limit = 10): Promise<number> {
    const pending = await this.prisma.inningsSummary.findMany({
      where: {
        matchId,
        aiStatus: 'PENDING',
      },
      orderBy: { createdAt: 'desc' },
      take: limit,
      select: { id: true },
    });

    for (const row of pending.reverse()) {
      setImmediate(() => {
        void this.generateForSummaryId(row.id).catch((err) => {
          console.error('[InningsSummaryService] Recovery error:', err);
        });
      });
    }

    return pending.length;
  }

  async getMatchSummaries(matchId: string, limit = 10): Promise<InningsSummaryRecord[]> {
    const rows = await this.prisma.inningsSummary.findMany({
      where: { matchId },
      include: { matchCycle: { select: { cycleNumber: true } } },
      orderBy: { createdAt: 'desc' },
      take: limit,
    });

    return rows.map((row) => serializeInningsSummary(row));
  }
}
