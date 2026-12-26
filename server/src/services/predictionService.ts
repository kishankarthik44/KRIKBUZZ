import { Prisma, type PrismaClient } from '@prisma/client';
import type {
  LeaderboardEntry,
  PredictionBucket,
  PredictionRecord,
  PredictionStatus,
} from '../../../shared/src/types.js';

const BUCKET_INDEX: Record<PredictionBucket, number> = {
  '0-5': 0,
  '6-10': 1,
  '11+': 2,
};

export class PredictionError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'PredictionError';
  }
}

export function runsToBucket(totalOverRuns: number): PredictionBucket {
  if (totalOverRuns <= 5) return '0-5';
  if (totalOverRuns <= 10) return '6-10';
  return '11+';
}

export function scorePrediction(
  predicted: PredictionBucket,
  actualRuns: number,
): {
  actualBucket: PredictionBucket;
  points: number;
  status: 'WON' | 'PARTIAL' | 'LOST';
} {
  const actualBucket = runsToBucket(actualRuns);
  const diff = Math.abs(BUCKET_INDEX[predicted] - BUCKET_INDEX[actualBucket]);

  if (diff === 0) {
    return { actualBucket, points: 10, status: 'WON' };
  }
  if (diff === 1) {
    return { actualBucket, points: 3, status: 'PARTIAL' };
  }
  return { actualBucket, points: 0, status: 'LOST' };
}

interface PredictionRowWithMeta {
  id: string;
  matchId: string;
  matchCycleId: string;
  userId: string;
  inningsNumber: number;
  overNumber: number;
  predictedValue: string;
  actualRuns: number | null;
  actualBucket: string | null;
  status: string;
  pointsAwarded: number;
  createdAt: Date;
  resolvedAt: Date | null;
  matchCycle?: { cycleNumber: number };
  user?: { displayName: string };
}

export function serializePrediction(
  row: PredictionRowWithMeta,
  cycleNumberOverride?: number,
): PredictionRecord {
  return {
    id: row.id,
    matchId: row.matchId,
    matchCycleId: row.matchCycleId,
    cycleNumber: cycleNumberOverride ?? row.matchCycle?.cycleNumber ?? 1,
    userId: row.userId,
    ...(row.user ? { userName: row.user.displayName } : {}),
    innings: row.inningsNumber,
    // External API exposes 1-indexed cricket overs (1..oversPerInnings) mapped from internal 0-indexed overNumber.
    over: row.overNumber + 1,
    bucket: row.predictedValue as PredictionBucket,
    actualRuns: row.actualRuns,
    actualBucket: (row.actualBucket as PredictionBucket | null) ?? null,
    status: row.status as PredictionStatus,
    pointsAwarded: row.pointsAwarded,
    createdAt: row.createdAt.toISOString(),
    resolvedAt: row.resolvedAt ? row.resolvedAt.toISOString() : null,
  };
}

export interface SubmitPredictionInput {
  matchId: string;
  userId: string;
  innings: number;
  /** 1-indexed target over (1..oversPerInnings) */
  over: number;
  bucket: PredictionBucket;
}

/**
 * Submits an over prediction inside a PostgreSQL transaction serialized against
 * the match simulator via `SELECT ... FOR UPDATE` on `matches`.
 *
 * Guarantees:
 * - No over-boundary race condition with the first legal or illegal delivery.
 * - At most one prediction per fan, match cycle, innings, and over (DB unique constraint).
 */
export async function submitPrediction(
  prisma: PrismaClient,
  input: SubmitPredictionInput,
): Promise<PredictionRecord> {
  const { matchId, userId, innings, over, bucket } = input;

  try {
    return await prisma.$transaction(async (tx) => {
      // Lock the exact same match row that LiveMatchEngine locks before delivering a ball.
      const lockedMatches = await tx.$queryRaw<
        Array<{
          id: string;
          oversPerInnings: number;
          currentCycleNumber: number;
          activeCycleId: string | null;
        }>
      >`
        SELECT id, "oversPerInnings", "currentCycleNumber", "activeCycleId"
        FROM matches
        WHERE id = ${matchId}
        FOR UPDATE
      `;

      const matchRow = lockedMatches[0];
      if (!matchRow) {
        throw new PredictionError(404, 'MATCH_NOT_FOUND', `Match "${matchId}" not found.`);
      }

      if (over < 1 || over > matchRow.oversPerInnings) {
        throw new PredictionError(
          400,
          'INVALID_OVER',
          `Over must be between 1 and ${matchRow.oversPerInnings}.`,
        );
      }

      if (!matchRow.activeCycleId) {
        throw new PredictionError(
          409,
          'MATCH_CYCLE_NOT_READY',
          'Match cycle is initializing. Please try again shortly.',
        );
      }

      const cycle = await tx.matchCycle.findUnique({
        where: { id: matchRow.activeCycleId },
      });

      if (!cycle || cycle.status === 'COMPLETED') {
        throw new PredictionError(
          409,
          'STALE_PREDICTION',
          'The previous match cycle just completed. Wait for the next match cycle to start.',
        );
      }

      if (innings < cycle.currentInningsNumber) {
        throw new PredictionError(
          409,
          'STALE_PREDICTION',
          `Innings ${innings} has already finished. Current innings is ${cycle.currentInningsNumber}.`,
        );
      }

      if (innings > cycle.currentInningsNumber) {
        throw new PredictionError(
          409,
          'INNINGS_NOT_ACTIVE',
          `Innings ${innings} has not started yet. Submit predictions for Innings ${cycle.currentInningsNumber}.`,
        );
      }

      const inningsRow = await tx.innings.findUnique({
        where: {
          matchCycleId_inningsNumber: {
            matchCycleId: cycle.id,
            inningsNumber: innings,
          },
        },
      });

      if (!inningsRow || inningsRow.status === 'COMPLETED') {
        throw new PredictionError(
          409,
          'PREDICTION_LOCKED',
          `Innings ${innings} has already completed.`,
        );
      }

      const targetOverIndex = over - 1;

      if (inningsRow.legalBalls >= (targetOverIndex + 1) * 6) {
        throw new PredictionError(
          409,
          'PREDICTION_LOCKED',
          `Over ${over} has already completed.`,
        );
      }

      if (inningsRow.legalBalls > targetOverIndex * 6) {
        throw new PredictionError(
          409,
          'PREDICTION_LOCKED',
          `Over ${over} is already in progress. Predictions must be submitted before the over starts.`,
        );
      }

      // Crucial check: even an illegal delivery (wide or no-ball) starts the over!
      const deliveriesInTargetOver = await tx.ball.count({
        where: {
          matchCycleId: cycle.id,
          inningsNumber: innings,
          overNumber: targetOverIndex,
        },
      });

      if (deliveriesInTargetOver > 0) {
        throw new PredictionError(
          409,
          'PREDICTION_LOCKED',
          `Over ${over} has already started (delivery bowled). Predictions lock before the first delivery, including wides and no-balls.`,
        );
      }

      const created = await tx.prediction.create({
        data: {
          matchId,
          userId,
          matchCycleId: cycle.id,
          inningsId: inningsRow.id,
          inningsNumber: innings,
          overNumber: targetOverIndex,
          predictionType: 'OVER_RUNS_BUCKET',
          predictedValue: bucket,
          status: 'PENDING',
        },
        include: {
          user: { select: { displayName: true } },
        },
      });

      return serializePrediction(created, cycle.cycleNumber);
    });
  } catch (error) {
    if (error instanceof PredictionError) {
      throw error;
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new PredictionError(
        409,
        'DUPLICATE_PREDICTION',
        `You already submitted a prediction for Innings ${innings}, Over ${over} in this match cycle.`,
      );
    }
    throw error;
  }
}

export interface OverSettlementOutcome {
  cycleNumber: number;
  inningsNumber: number;
  /** 0-indexed overNumber */
  overNumber: number;
  actualRuns: number;
  actualBucket: PredictionBucket;
  settledPredictions: PredictionRecord[];
}

/**
 * Settles all PENDING predictions for a completed over inside an active Prisma
 * transaction. Uses conditional `updateMany({ where: { id, status: 'PENDING' } })`
 * to guarantee exactly-once point awarding even if invoked repeatedly.
 */
export async function settleCompletedOverTx(
  tx: Prisma.TransactionClient,
  params: {
    matchCycleId: string;
    cycleNumber: number;
    inningsNumber: number;
    overNumber: number;
    occurredAt: Date;
  },
): Promise<OverSettlementOutcome | null> {
  const { matchCycleId, cycleNumber, inningsNumber, overNumber, occurredAt } = params;

  const pending = await tx.prediction.findMany({
    where: {
      matchCycleId,
      inningsNumber,
      overNumber,
      status: 'PENDING',
    },
    include: {
      user: { select: { displayName: true } },
    },
  });

  if (pending.length === 0) {
    return null;
  }

  // Sum ALL runs in this over, including wides, no-balls, and runs off the bat.
  const agg = await tx.ball.aggregate({
    where: {
      matchCycleId,
      inningsNumber,
      overNumber,
    },
    _sum: {
      totalRuns: true,
    },
  });

  const actualRuns = agg._sum.totalRuns ?? 0;
  const actualBucket = runsToBucket(actualRuns);
  const settledPredictions: PredictionRecord[] = [];

  for (const pred of pending) {
    const scored = scorePrediction(pred.predictedValue as PredictionBucket, actualRuns);

    // Atomic compare-and-set transition: only awards points if row transitioned from PENDING.
    const updated = await tx.prediction.updateMany({
      where: {
        id: pred.id,
        status: 'PENDING',
      },
      data: {
        status: scored.status,
        pointsAwarded: scored.points,
        actualRuns,
        actualBucket: scored.actualBucket,
        resolvedAt: occurredAt,
      },
    });

    if (updated.count === 1) {
      if (scored.points > 0) {
        await tx.user.update({
          where: { id: pred.userId },
          data: { points: { increment: scored.points } },
        });
      }

      settledPredictions.push(
        serializePrediction(
          {
            ...pred,
            status: scored.status,
            pointsAwarded: scored.points,
            actualRuns,
            actualBucket: scored.actualBucket,
            resolvedAt: occurredAt,
          },
          cycleNumber,
        ),
      );
    }
  }

  if (settledPredictions.length === 0) {
    return null;
  }

  return {
    cycleNumber,
    inningsNumber,
    overNumber,
    actualRuns,
    actualBucket,
    settledPredictions,
  };
}

/**
 * Standalone idempotent wrapper for settling a completed over (useful for recovery
 * jobs and automated idempotency verification).
 */
export async function settleCompletedOver(
  prisma: PrismaClient,
  params: {
    matchCycleId: string;
    cycleNumber: number;
    inningsNumber: number;
    overNumber: number;
  },
): Promise<OverSettlementOutcome | null> {
  return prisma.$transaction((tx) =>
    settleCompletedOverTx(tx, {
      ...params,
      occurredAt: new Date(),
    }),
  );
}

/**
 * Marks any remaining PENDING predictions for an innings that ended early
 * (all-out or target chased mid-over) as VOID so incomplete or unplayed overs
 * never remain stuck in PENDING or award unfair scores.
 */
export async function voidUnfinishedInningsPredictionsTx(
  tx: Prisma.TransactionClient,
  params: {
    matchCycleId: string;
    cycleNumber: number;
    inningsNumber: number;
    occurredAt: Date;
  },
): Promise<PredictionRecord[]> {
  const { matchCycleId, cycleNumber, inningsNumber, occurredAt } = params;

  const remaining = await tx.prediction.findMany({
    where: {
      matchCycleId,
      inningsNumber,
      status: 'PENDING',
    },
    include: {
      user: { select: { displayName: true } },
    },
  });

  if (remaining.length === 0) {
    return [];
  }

  const voided: PredictionRecord[] = [];
  for (const pred of remaining) {
    const updated = await tx.prediction.updateMany({
      where: { id: pred.id, status: 'PENDING' },
      data: {
        status: 'VOID',
        pointsAwarded: 0,
        resolvedAt: occurredAt,
      },
    });
    if (updated.count === 1) {
      voided.push(
        serializePrediction(
          {
            ...pred,
            status: 'VOID',
            pointsAwarded: 0,
            resolvedAt: occurredAt,
          },
          cycleNumber,
        ),
      );
    }
  }

  return voided;
}

/**
 * Computes the cumulative match leaderboard across all match cycles for `matchId`.
 * Only settled scored predictions (`WON`, `PARTIAL`, `LOST`) count toward accuracy
 * and predictionCount (`PENDING` and `VOID` overs are excluded).
 *
 * Deterministic tie-breaking order:
 * 1. totalPoints DESC
 * 2. correctPredictions (10-pt exact matches) DESC
 * 3. accuracy (%) DESC
 * 4. predictionCount DESC
 * 5. userId ASC
 */
export async function getMatchLeaderboard(
  prisma: PrismaClient,
  matchId: string,
): Promise<LeaderboardEntry[]> {
  const settledRows = await prisma.prediction.findMany({
    where: {
      matchId,
      status: { in: ['WON', 'PARTIAL', 'LOST'] },
    },
    select: {
      userId: true,
      status: true,
      pointsAwarded: true,
      user: {
        select: {
          displayName: true,
        },
      },
    },
  });

  const byUser = new Map<
    string,
    {
      userId: string;
      name: string;
      totalPoints: number;
      predictionCount: number;
      correctPredictions: number;
      adjacentPredictions: number;
    }
  >();

  for (const row of settledRows) {
    let agg = byUser.get(row.userId);
    if (!agg) {
      agg = {
        userId: row.userId,
        name: row.user.displayName,
        totalPoints: 0,
        predictionCount: 0,
        correctPredictions: 0,
        adjacentPredictions: 0,
      };
      byUser.set(row.userId, agg);
    }

    agg.totalPoints += row.pointsAwarded;
    agg.predictionCount += 1;
    if (row.status === 'WON') {
      agg.correctPredictions += 1;
    } else if (row.status === 'PARTIAL') {
      agg.adjacentPredictions += 1;
    }
  }

  const ranked = Array.from(byUser.values()).map((entry) => ({
    ...entry,
    accuracy:
      entry.predictionCount > 0
        ? Math.round((entry.correctPredictions / entry.predictionCount) * 10_000) / 100
        : 0,
  }));

  ranked.sort((a, b) => {
    if (b.totalPoints !== a.totalPoints) return b.totalPoints - a.totalPoints;
    if (b.correctPredictions !== a.correctPredictions) {
      return b.correctPredictions - a.correctPredictions;
    }
    if (b.accuracy !== a.accuracy) return b.accuracy - a.accuracy;
    if (b.predictionCount !== a.predictionCount) return b.predictionCount - a.predictionCount;
    return a.userId.localeCompare(b.userId);
  });

  return ranked.map((entry, idx) => ({
    rank: idx + 1,
    ...entry,
  }));
}

export async function getUserMatchPredictions(
  prisma: PrismaClient,
  matchId: string,
  userId: string,
): Promise<PredictionRecord[]> {
  const rows = await prisma.prediction.findMany({
    where: { matchId, userId },
    include: {
      matchCycle: { select: { cycleNumber: true } },
    },
    orderBy: [{ createdAt: 'desc' }],
    take: 40,
  });

  return rows.map((row) => serializePrediction(row));
}
