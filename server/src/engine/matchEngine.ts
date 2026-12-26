import {
  Prisma,
  type AICommentary,
  type Ball,
  type Innings,
  type Match,
  type PrismaClient,
} from '@prisma/client';
import type {
  BallEvent,
  BatterStats,
  BowlerStats,
  DeliveryOutcome,
  ExtraType,
  MatchSummary,
  RecentDeliveryChip,
  ScoreboardState,
  WicketType,
  WsChatMessage,
  WsCommentaryMessage,
  WsInningsSummaryMessage,
  WsLeaderboardUpdateMessage,
  WsPredictionSettledMessage,
} from '../../../shared/src/types.js';
import { serializeAiCommentary } from '../ai/commentaryService.js';
import type { PostgresAdvisoryLock } from '../db/advisoryLock.js';
import {
  getMatchLeaderboard,
  settleCompletedOverTx,
  voidUnfinishedInningsPredictionsTx,
  type OverSettlementOutcome,
} from '../services/predictionService.js';
import {
  applyDelivery,
  buildScoreboardState,
  calculateRunRate,
  createInitialInningsState,
  extractInningsLeaders,
  formatOvers,
  sampleT20Delivery,
  type DeliverySpec,
  type FirstInningsSummaryRef,
  type InningsState,
} from './cricketRules.js';
import { DEMO_MATCH_META, DEMO_TEAM_A, DEMO_TEAM_B, type TeamSquad } from './teams.js';

export interface BallBroadcaster {
  publishBall(event: BallEvent): void;
  publishMatchEvent?: (
    matchId: string,
    event:
      | WsCommentaryMessage
      | WsInningsSummaryMessage
      | WsPredictionSettledMessage
      | WsLeaderboardUpdateMessage
      | WsChatMessage,
  ) => void;
}

export type AsyncBallListener = (event: BallEvent) => void | Promise<void>;
export type AsyncInningsSummaryListener = (summaryId: string) => void | Promise<void>;

export interface MatchEngineOptions {
  prisma: PrismaClient;
  broadcaster: BallBroadcaster;
  matchId?: string;
  intervalMs?: number;
  oversPerInnings?: number;
  advisoryLock?: PostgresAdvisoryLock;
  deliveryGenerator?: () => DeliverySpec;
}

export function serializeBallRecord(
  ball: Ball & { aiCommentary?: AICommentary | null },
  serverSentAtMs?: number,
): BallEvent {
  return {
    type: 'ball',
    seq: ball.seq,
    ballId: ball.id,
    matchId: ball.matchId,
    cycleNumber: ball.cycleNumber,
    innings: ball.inningsNumber,
    over: ball.overLabel,
    overNumber: ball.overNumber,
    ballInOver: ball.ballInOver,
    isLegal: ball.isLegal,
    outcome: ball.outcome as DeliveryOutcome,
    label: ball.label,
    runsOffBat: ball.runsOffBat,
    extras: ball.extras,
    totalRuns: ball.totalRuns,
    extraType: (ball.extraType as ExtraType | null) ?? null,
    isWicket: ball.isWicket,
    wicketType: (ball.wicketType as WicketType | null) ?? null,
    dismissedBatsman: ball.dismissedBatsman ?? null,
    batsman: ball.batsman,
    nonStriker: ball.nonStriker,
    bowler: ball.bowler,
    commentary: ball.commentary,
    aiCommentary: ball.aiCommentary ? serializeAiCommentary(ball.aiCommentary) : null,
    scoreboard: ball.scoreboardSnapshot as unknown as ScoreboardState,
    timestamp: ball.occurredAt.toISOString(),
    serverSentAtMs: serverSentAtMs ?? ball.occurredAt.getTime(),
  };
}

function inningsRowToState(row: Innings, maxOvers: number): InningsState {
  return {
    inningsNumber: row.inningsNumber,
    battingTeam: row.battingTeam,
    battingTeamShort: row.battingTeamShort,
    bowlingTeam: row.bowlingTeam,
    bowlingTeamShort: row.bowlingTeamShort,
    runs: row.runs,
    wickets: row.wickets,
    legalBalls: row.legalBalls,
    extras: row.extras,
    wides: row.wides,
    noBalls: row.noBalls,
    fours: row.fours,
    sixes: row.sixes,
    targetRuns: row.targetRuns,
    maxOvers,
    strikerName: row.strikerName,
    nonStrikerName: row.nonStrikerName,
    currentBowlerName: row.currentBowlerName,
    lastBowlerName: row.lastBowlerName,
    nextBatterIndex: row.nextBatterIndex,
    battersState: row.battersState as unknown as BatterStats[],
    bowlersState: row.bowlersState as unknown as BowlerStats[],
  };
}

function getSquadsForCycle(cycleNumber: number, inningsNumber: number): {
  battingSquad: TeamSquad;
  bowlingSquad: TeamSquad;
} {
  // Alternate who bats first on each new match cycle so looped matches feel fresh.
  const teamABatsFirst = cycleNumber % 2 === 1;
  if (inningsNumber === 1) {
    return teamABatsFirst
      ? { battingSquad: DEMO_TEAM_A, bowlingSquad: DEMO_TEAM_B }
      : { battingSquad: DEMO_TEAM_B, bowlingSquad: DEMO_TEAM_A };
  }
  return teamABatsFirst
    ? { battingSquad: DEMO_TEAM_B, bowlingSquad: DEMO_TEAM_A }
    : { battingSquad: DEMO_TEAM_A, bowlingSquad: DEMO_TEAM_B };
}

export class LiveMatchEngine {
  private readonly prisma: PrismaClient;
  private readonly broadcaster: BallBroadcaster;
  private readonly matchId: string;
  private readonly intervalMs: number;
  private readonly oversPerInnings: number;
  private readonly advisoryLock?: PostgresAdvisoryLock;
  private readonly deliveryGenerator: () => DeliverySpec;

  private readonly asyncListeners = new Set<AsyncBallListener>();
  private readonly inningsSummaryListeners = new Set<AsyncInningsSummaryListener>();

  private running = false;
  private timer: NodeJS.Timeout | null = null;
  private stepQueue: Promise<unknown> = Promise.resolve();
  private activeSteps = 0;

  constructor(options: MatchEngineOptions) {
    this.prisma = options.prisma;
    this.broadcaster = options.broadcaster;
    this.matchId = options.matchId ?? DEMO_MATCH_META.id;
    this.intervalMs = options.intervalMs ?? 2500;
    this.oversPerInnings = options.oversPerInnings ?? DEMO_MATCH_META.oversPerInnings;
    this.advisoryLock = options.advisoryLock;
    this.deliveryGenerator = options.deliveryGenerator ?? (() => sampleT20Delivery());
  }

  /**
   * Registers a decoupled non-blocking listener (e.g. future AI commentary generation).
   * Listeners execute via setImmediate after DB commit and WS broadcast and are
   * strictly isolated so slow or failing AI calls can never block ball delivery.
   */
  onBallCommitted(listener: AsyncBallListener): () => void {
    this.asyncListeners.add(listener);
    return () => {
      this.asyncListeners.delete(listener);
    };
  }

  onInningsSummaryCreated(listener: AsyncInningsSummaryListener): () => void {
    this.inningsSummaryListeners.add(listener);
    return () => {
      this.inningsSummaryListeners.delete(listener);
    };
  }

  isRunning(): boolean {
    return this.running;
  }

  async ensureInitialized(): Promise<Match> {
    return this.prisma.$transaction(async (tx) => {
      let match = await tx.match.findUnique({ where: { id: this.matchId } });

      if (!match) {
        match = await tx.match.create({
          data: {
            id: this.matchId,
            title: DEMO_MATCH_META.title,
            format: DEMO_MATCH_META.format,
            teamAName: DEMO_TEAM_A.name,
            teamAShort: DEMO_TEAM_A.shortName,
            teamBName: DEMO_TEAM_B.name,
            teamBShort: DEMO_TEAM_B.shortName,
            oversPerInnings: this.oversPerInnings,
            status: 'LIVE',
            currentCycleNumber: 1,
            currentSeq: 0,
          },
        });
      }

      const activeCycle = match.activeCycleId
        ? await tx.matchCycle.findUnique({
            where: { id: match.activeCycleId },
            include: { innings: true },
          })
        : null;

      if (!activeCycle || activeCycle.status === 'COMPLETED') {
        const nextCycleNumber = activeCycle ? activeCycle.cycleNumber + 1 : match.currentCycleNumber;
        const { battingSquad, bowlingSquad } = getSquadsForCycle(nextCycleNumber, 1);
        const initialInnings = createInitialInningsState({
          inningsNumber: 1,
          battingSquad,
          bowlingSquad,
          maxOvers: match.oversPerInnings,
          targetRuns: null,
        });

        const cycle = await tx.matchCycle.create({
          data: {
            matchId: match.id,
            cycleNumber: nextCycleNumber,
            status: 'LIVE',
            currentInningsNumber: 1,
          },
        });

        await tx.innings.create({
          data: {
            matchCycleId: cycle.id,
            inningsNumber: 1,
            battingTeam: initialInnings.battingTeam,
            battingTeamShort: initialInnings.battingTeamShort,
            bowlingTeam: initialInnings.bowlingTeam,
            bowlingTeamShort: initialInnings.bowlingTeamShort,
            strikerName: initialInnings.strikerName,
            nonStrikerName: initialInnings.nonStrikerName,
            currentBowlerName: initialInnings.currentBowlerName,
            nextBatterIndex: initialInnings.nextBatterIndex,
            battersState: initialInnings.battersState as unknown as Prisma.InputJsonValue,
            bowlersState: initialInnings.bowlersState as unknown as Prisma.InputJsonValue,
          },
        });

        match = await tx.match.update({
          where: { id: match.id },
          data: {
            currentCycleNumber: nextCycleNumber,
            activeCycleId: cycle.id,
            status: 'LIVE',
          },
        });
      }

      return match;
    });
  }

  async start(): Promise<boolean> {
    if (this.running) {
      return true;
    }

    await this.ensureInitialized();

    if (this.advisoryLock) {
      const acquired = await this.advisoryLock.tryAcquire();
      if (!acquired) {
        console.warn(
          `[MatchEngine] Another worker already holds the simulation lock for match "${this.matchId}". Running in observer mode.`,
        );
        return false;
      }
    }

    this.running = true;
    console.log(
      `[MatchEngine] Started live simulation for match "${this.matchId}" (cadence: ${this.intervalMs}ms).`,
    );
    this.scheduleNextTick(this.intervalMs);
    return true;
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    await this.stepQueue.catch(() => undefined);
    if (this.advisoryLock) {
      await this.advisoryLock.release();
    }
  }

  private scheduleNextTick(delayMs: number): void {
    if (!this.running) {
      return;
    }
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.timer = setTimeout(() => {
      void this.runScheduledTick();
    }, Math.max(0, delayMs));
    this.timer.unref();
  }

  private async runScheduledTick(): Promise<void> {
    if (!this.running) {
      return;
    }

    const startedAt = Date.now();
    // Skip scheduled auto-tick if a manual admin step or previous tick is currently executing.
    if (this.activeSteps === 0) {
      try {
        await this.stepOnce();
      } catch (error) {
        console.error('[MatchEngine] Tick failed (will retry on next interval):', error);
      }
    }

    if (!this.running) {
      return;
    }

    const elapsed = Date.now() - startedAt;
    const nextDelay = Math.max(25, this.intervalMs - elapsed);
    this.scheduleNextTick(nextDelay);
  }

  /**
   * Executes a single atomic ball delivery on a strictly serialized queue:
   * 1. Serializes in-process callers (auto-timer and manual admin simulate).
   * 2. Serializes DB sequence assignment with a row lock (`SELECT ... FOR UPDATE`).
   * 3. Persists Ball + updated Innings + over prediction settlement in one transaction.
   * 4. Broadcasts over WebSocket ONLY AFTER PostgreSQL commits.
   * 5. Dispatches non-blocking async listeners via setImmediate.
   */
  async stepOnce(overrideSpec?: DeliverySpec): Promise<BallEvent | null> {
    const run = async (): Promise<BallEvent> => {
      this.activeSteps += 1;
      try {
        return await this.executeSingleDelivery(overrideSpec);
      } finally {
        this.activeSteps -= 1;
      }
    };

    const nextTask = this.stepQueue.then(run, run);
    this.stepQueue = nextTask.catch(() => undefined);
    return nextTask;
  }

  /**
   * Admin-triggered manual simulation. Strictly serialized behind any in-flight
   * automatic tick and resets the auto-tick timer cleanly afterward.
   */
  async simulateManual(count = 1): Promise<BallEvent[]> {
    const clamped = Math.max(1, Math.min(6, Math.trunc(count)));
    const results: BallEvent[] = [];

    for (let i = 0; i < clamped; i++) {
      const ball = await this.stepOnce();
      if (ball) {
        results.push(ball);
      }
    }

    if (this.running) {
      this.scheduleNextTick(this.intervalMs);
    }

    return results;
  }

  getMatchId(): string {
    return this.matchId;
  }

  private async executeSingleDelivery(overrideSpec?: DeliverySpec): Promise<BallEvent> {
    const spec = overrideSpec ?? this.deliveryGenerator();

    const txResult = await this.prisma.$transaction(async (tx) => {
      // 1. Row-level lock guarantees strictly increasing seq numbers without gaps or collisions.
      const lockedRows = await tx.$queryRaw<
        Array<{
          id: string;
          currentSeq: number;
          currentCycleNumber: number;
          activeCycleId: string | null;
          oversPerInnings: number;
        }>
      >`
        SELECT id, "currentSeq", "currentCycleNumber", "activeCycleId", "oversPerInnings"
        FROM matches
        WHERE id = ${this.matchId}
        FOR UPDATE
      `;

      const matchRow = lockedRows[0];
      if (!matchRow) {
        throw new Error(`Match "${this.matchId}" not found in database`);
      }

      // 2. Load active cycle, or seamlessly create the next MatchCycle if the previous completed.
      let cycle = matchRow.activeCycleId
        ? await tx.matchCycle.findUnique({ where: { id: matchRow.activeCycleId } })
        : null;

      if (!cycle || cycle.status === 'COMPLETED') {
        const nextCycleNumber = cycle ? cycle.cycleNumber + 1 : matchRow.currentCycleNumber;
        const { battingSquad, bowlingSquad } = getSquadsForCycle(nextCycleNumber, 1);
        const initInnings = createInitialInningsState({
          inningsNumber: 1,
          battingSquad,
          bowlingSquad,
          maxOvers: matchRow.oversPerInnings,
          targetRuns: null,
        });

        cycle = await tx.matchCycle.create({
          data: {
            matchId: this.matchId,
            cycleNumber: nextCycleNumber,
            status: 'LIVE',
            currentInningsNumber: 1,
          },
        });

        await tx.innings.create({
          data: {
            matchCycleId: cycle.id,
            inningsNumber: 1,
            battingTeam: initInnings.battingTeam,
            battingTeamShort: initInnings.battingTeamShort,
            bowlingTeam: initInnings.bowlingTeam,
            bowlingTeamShort: initInnings.bowlingTeamShort,
            strikerName: initInnings.strikerName,
            nonStrikerName: initInnings.nonStrikerName,
            currentBowlerName: initInnings.currentBowlerName,
            nextBatterIndex: initInnings.nextBatterIndex,
            battersState: initInnings.battersState as unknown as Prisma.InputJsonValue,
            bowlersState: initInnings.bowlersState as unknown as Prisma.InputJsonValue,
          },
        });

        await tx.match.update({
          where: { id: this.matchId },
          data: {
            currentCycleNumber: nextCycleNumber,
            activeCycleId: cycle.id,
          },
        });
      }

      // 3. Load current live innings for this cycle.
      let inningsRow = await tx.innings.findUnique({
        where: {
          matchCycleId_inningsNumber: {
            matchCycleId: cycle.id,
            inningsNumber: cycle.currentInningsNumber,
          },
        },
      });

      if (!inningsRow) {
        const { battingSquad, bowlingSquad } = getSquadsForCycle(
          cycle.cycleNumber,
          cycle.currentInningsNumber,
        );
        const initInnings = createInitialInningsState({
          inningsNumber: cycle.currentInningsNumber,
          battingSquad,
          bowlingSquad,
          maxOvers: matchRow.oversPerInnings,
          targetRuns: cycle.targetRuns,
        });

        inningsRow = await tx.innings.create({
          data: {
            matchCycleId: cycle.id,
            inningsNumber: cycle.currentInningsNumber,
            battingTeam: initInnings.battingTeam,
            battingTeamShort: initInnings.battingTeamShort,
            bowlingTeam: initInnings.bowlingTeam,
            bowlingTeamShort: initInnings.bowlingTeamShort,
            targetRuns: initInnings.targetRuns,
            strikerName: initInnings.strikerName,
            nonStrikerName: initInnings.nonStrikerName,
            currentBowlerName: initInnings.currentBowlerName,
            nextBatterIndex: initInnings.nextBatterIndex,
            battersState: initInnings.battersState as unknown as Prisma.InputJsonValue,
            bowlersState: initInnings.bowlersState as unknown as Prisma.InputJsonValue,
          },
        });
      }

      // Load 1st innings summary if we are in the 2nd innings.
      let firstInningsScore: FirstInningsSummaryRef | null = null;
      if (cycle.currentInningsNumber === 2) {
        const firstInnings = await tx.innings.findUnique({
          where: {
            matchCycleId_inningsNumber: {
              matchCycleId: cycle.id,
              inningsNumber: 1,
            },
          },
        });
        if (firstInnings) {
          firstInningsScore = {
            team: firstInnings.battingTeam,
            teamShort: firstInnings.battingTeamShort,
            runs: firstInnings.runs,
            wickets: firstInnings.wickets,
            overs: formatOvers(firstInnings.legalBalls),
          };
        }
      }

      // Load recent balls in this innings for the scoreboard strip.
      const prevBalls = await tx.ball.findMany({
        where: { inningsId: inningsRow.id },
        orderBy: { seq: 'desc' },
        take: 11,
        select: {
          seq: true,
          overLabel: true,
          label: true,
          outcome: true,
          isLegal: true,
          isWicket: true,
          totalRuns: true,
        },
      });
      const previousRecentDeliveries: RecentDeliveryChip[] = prevBalls.reverse().map((b) => ({
        seq: b.seq,
        over: b.overLabel,
        label: b.label,
        outcome: b.outcome as DeliveryOutcome,
        isLegal: b.isLegal,
        isWicket: b.isWicket,
        totalRuns: b.totalRuns,
      }));

      // 4. Pure state transition.
      const nextSeq = matchRow.currentSeq + 1;
      const currentState = inningsRowToState(inningsRow, matchRow.oversPerInnings);
      const transition = applyDelivery(currentState, spec, {
        matchId: this.matchId,
        cycleNumber: cycle.cycleNumber,
        seq: nextSeq,
        previousRecentDeliveries,
        firstInningsScore,
      });

      const occurredAt = new Date();

      // 5. Persist updated innings state.
      await tx.innings.update({
        where: { id: inningsRow.id },
        data: {
          runs: transition.nextState.runs,
          wickets: transition.nextState.wickets,
          legalBalls: transition.nextState.legalBalls,
          extras: transition.nextState.extras,
          wides: transition.nextState.wides,
          noBalls: transition.nextState.noBalls,
          fours: transition.nextState.fours,
          sixes: transition.nextState.sixes,
          status: transition.inningsEnded ? 'COMPLETED' : 'LIVE',
          completedAt: transition.inningsEnded ? occurredAt : null,
          strikerName: transition.nextState.strikerName,
          nonStrikerName: transition.nextState.nonStrikerName,
          currentBowlerName: transition.nextState.currentBowlerName,
          lastBowlerName: transition.nextState.lastBowlerName,
          nextBatterIndex: transition.nextState.nextBatterIndex,
          battersState: transition.nextState.battersState as unknown as Prisma.InputJsonValue,
          bowlersState: transition.nextState.bowlersState as unknown as Prisma.InputJsonValue,
        },
      });

      // 6. Persist immutable Ball delivery record with scoreboard snapshot.
      const createdBall = await tx.ball.create({
        data: {
          matchId: this.matchId,
          matchCycleId: cycle.id,
          inningsId: inningsRow.id,
          seq: nextSeq,
          cycleNumber: cycle.cycleNumber,
          inningsNumber: inningsRow.inningsNumber,
          overNumber: transition.overNumber,
          ballInOver: transition.ballInOver,
          overLabel: transition.overLabel,
          isLegal: spec.isLegal,
          outcome: spec.outcome,
          label: spec.label,
          runsOffBat: spec.runsOffBat,
          extras: spec.extras,
          totalRuns: transition.totalRuns,
          extraType: spec.extraType,
          isWicket: spec.isWicket,
          wicketType: spec.wicketType,
          dismissedBatsman: transition.dismissedBatsman,
          batsman: transition.batsman,
          nonStriker: transition.nonStriker,
          bowler: transition.bowler,
          commentary: transition.commentary,
          scoreboardSnapshot: transition.scoreboard as unknown as Prisma.InputJsonValue,
          occurredAt,
        },
      });

      // 6b. Settle over predictions atomically when a legal delivery completes an over.
      let settlementOutcome: OverSettlementOutcome | null = null;
      if (spec.isLegal && transition.nextState.legalBalls % 6 === 0) {
        settlementOutcome = await settleCompletedOverTx(tx, {
          matchCycleId: cycle.id,
          cycleNumber: cycle.cycleNumber,
          inningsNumber: inningsRow.inningsNumber,
          overNumber: transition.overNumber,
          occurredAt,
        });
      }

      // 6c. Void any still-PENDING predictions if the innings ended early (incomplete/unplayed overs).
      let voidedPredictions: Awaited<ReturnType<typeof voidUnfinishedInningsPredictionsTx>> = [];
      if (transition.inningsEnded) {
        voidedPredictions = await voidUnfinishedInningsPredictionsTx(tx, {
          matchCycleId: cycle.id,
          cycleNumber: cycle.cycleNumber,
          inningsNumber: inningsRow.inningsNumber,
          occurredAt,
        });
      }

      // 7. Handle innings transition or match cycle completion atomically.
      let createdSummaryId: string | null = null;
      if (transition.inningsEnded) {
        const leaders = extractInningsLeaders(transition.nextState);
        const createdSummary = await tx.inningsSummary.create({
          data: {
            matchId: this.matchId,
            matchCycleId: cycle.id,
            inningsId: inningsRow.id,
            inningsNumber: inningsRow.inningsNumber,
            battingTeam: transition.nextState.battingTeam,
            bowlingTeam: transition.nextState.bowlingTeam,
            totalRuns: transition.nextState.runs,
            totalWickets: transition.nextState.wickets,
            legalBalls: transition.nextState.legalBalls,
            overs: formatOvers(transition.nextState.legalBalls),
            runRate: calculateRunRate(transition.nextState.runs, transition.nextState.legalBalls),
            fours: transition.nextState.fours,
            sixes: transition.nextState.sixes,
            extras: transition.nextState.extras,
            topScorer: leaders.topScorer,
            topScorerRuns: leaders.topScorerRuns,
            bestBowler: leaders.bestBowler,
            bestBowlerFigures: leaders.bestBowlerFigures,
            aiStatus: 'PENDING',
          },
          select: { id: true },
        });
        createdSummaryId = createdSummary.id;

        if (inningsRow.inningsNumber === 1) {
          const targetRuns = transition.nextState.runs + 1;
          const { battingSquad, bowlingSquad } = getSquadsForCycle(cycle.cycleNumber, 2);
          const secondInnings = createInitialInningsState({
            inningsNumber: 2,
            battingSquad,
            bowlingSquad,
            maxOvers: matchRow.oversPerInnings,
            targetRuns,
          });

          await tx.innings.create({
            data: {
              matchCycleId: cycle.id,
              inningsNumber: 2,
              battingTeam: secondInnings.battingTeam,
              battingTeamShort: secondInnings.battingTeamShort,
              bowlingTeam: secondInnings.bowlingTeam,
              bowlingTeamShort: secondInnings.bowlingTeamShort,
              targetRuns,
              strikerName: secondInnings.strikerName,
              nonStrikerName: secondInnings.nonStrikerName,
              currentBowlerName: secondInnings.currentBowlerName,
              nextBatterIndex: secondInnings.nextBatterIndex,
              battersState: secondInnings.battersState as unknown as Prisma.InputJsonValue,
              bowlersState: secondInnings.bowlersState as unknown as Prisma.InputJsonValue,
            },
          });

          await tx.matchCycle.update({
            where: { id: cycle.id },
            data: {
              currentInningsNumber: 2,
              targetRuns,
            },
          });
        } else {
          await tx.matchCycle.update({
            where: { id: cycle.id },
            data: {
              status: 'COMPLETED',
              winnerTeam: transition.winnerTeam,
              resultText: transition.resultText,
              completedAt: occurredAt,
            },
          });
        }
      }

      // 8. Advance match sequence pointer.
      await tx.match.update({
        where: { id: this.matchId },
        data: {
          currentSeq: nextSeq,
          currentCycleNumber: cycle.cycleNumber,
          activeCycleId: cycle.id,
          status: 'LIVE',
        },
      });

      return {
        createdBall,
        createdSummaryId,
        settlementOutcome,
        voidedPredictions,
      };
    });

    // Transaction has committed to PostgreSQL! Now stamp send time and broadcast.
    const ballEvent = serializeBallRecord(txResult.createdBall, Date.now());
    this.broadcaster.publishBall(ballEvent);

    // Broadcast prediction settlement & updated leaderboard over the same WS hub.
    if (
      this.broadcaster.publishMatchEvent &&
      (txResult.settlementOutcome || txResult.voidedPredictions.length > 0)
    ) {
      const nowIso = new Date().toISOString();

      if (txResult.settlementOutcome) {
        this.broadcaster.publishMatchEvent(this.matchId, {
          type: 'prediction_settled',
          matchId: this.matchId,
          cycleNumber: txResult.settlementOutcome.cycleNumber,
          innings: txResult.settlementOutcome.inningsNumber,
          over: txResult.settlementOutcome.overNumber + 1,
          actualRuns: txResult.settlementOutcome.actualRuns,
          actualBucket: txResult.settlementOutcome.actualBucket,
          settlements: txResult.settlementOutcome.settledPredictions,
          timestamp: nowIso,
        });
      }

      if (txResult.voidedPredictions.length > 0) {
        const firstVoided = txResult.voidedPredictions[0]!;
        this.broadcaster.publishMatchEvent(this.matchId, {
          type: 'prediction_settled',
          matchId: this.matchId,
          cycleNumber: firstVoided.cycleNumber,
          innings: firstVoided.innings,
          over: firstVoided.over,
          actualRuns: null,
          actualBucket: null,
          settlements: txResult.voidedPredictions,
          timestamp: nowIso,
        });
      }

      if (txResult.settlementOutcome) {
        // Compute & push updated leaderboard without blocking the ball broadcast path.
        const leaderboard = await getMatchLeaderboard(this.prisma, this.matchId);
        this.broadcaster.publishMatchEvent(this.matchId, {
          type: 'leaderboard_update',
          matchId: this.matchId,
          scope: 'all_cycles',
          leaderboard,
          timestamp: new Date().toISOString(),
        });
      }
    }

    // Notify decoupled async listeners (e.g. AI commentary & innings summary) without blocking.
    if (this.asyncListeners.size > 0) {
      for (const listener of this.asyncListeners) {
        setImmediate(() => {
          Promise.resolve(listener(ballEvent)).catch((err) => {
            console.error('[MatchEngine] Async ball listener error (isolated):', err);
          });
        });
      }
    }

    if (txResult.createdSummaryId && this.inningsSummaryListeners.size > 0) {
      const summaryId = txResult.createdSummaryId;
      for (const listener of this.inningsSummaryListeners) {
        setImmediate(() => {
          Promise.resolve(listener(summaryId)).catch((err) => {
            console.error('[MatchEngine] Async innings summary listener error (isolated):', err);
          });
        });
      }
    }

    return ballEvent;
  }
}

export async function getMatchSummary(
  prisma: PrismaClient,
  matchId: string,
): Promise<MatchSummary | null> {
  const match = await prisma.match.findUnique({ where: { id: matchId } });
  if (!match) {
    return null;
  }

  const recentBallRows = await prisma.ball.findMany({
    where: { matchId },
    include: { aiCommentary: true },
    orderBy: { seq: 'desc' },
    take: 30,
  });

  const recentBalls = recentBallRows.reverse().map((row) => serializeBallRecord(row));
  const latestBall = recentBalls[recentBalls.length - 1];

  let scoreboard: ScoreboardState;
  if (latestBall) {
    scoreboard = latestBall.scoreboard;
  } else {
    const cycle = match.activeCycleId
      ? await prisma.matchCycle.findUnique({
          where: { id: match.activeCycleId },
          include: { innings: true },
        })
      : null;

    const currentInnings = cycle?.innings.find(
      (i) => i.inningsNumber === cycle.currentInningsNumber,
    );

    const state = currentInnings
      ? inningsRowToState(currentInnings, match.oversPerInnings)
      : createInitialInningsState({
          inningsNumber: 1,
          battingSquad: DEMO_TEAM_A,
          bowlingSquad: DEMO_TEAM_B,
          maxOvers: match.oversPerInnings,
          targetRuns: null,
        });

    scoreboard = buildScoreboardState({
      state,
      matchId: match.id,
      cycleNumber: match.currentCycleNumber,
      recentDeliveries: [],
      firstInningsScore: null,
      matchStatus: 'LIVE',
      resultText: null,
    });
  }

  return {
    id: match.id,
    title: match.title,
    format: match.format,
    teamAName: match.teamAName,
    teamAShort: match.teamAShort,
    teamBName: match.teamBName,
    teamBShort: match.teamBShort,
    oversPerInnings: match.oversPerInnings,
    status: match.status,
    currentCycleNumber: match.currentCycleNumber,
    currentSeq: match.currentSeq,
    scoreboard,
    recentBalls,
  };
}
