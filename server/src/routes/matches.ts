import { Router } from 'express';
import type { PrismaClient } from '@prisma/client';
import {
  matchIdParamSchema,
  simulateBodySchema,
  sinceQuerySchema,
  summariesQuerySchema,
} from '../../../shared/src/schemas.js';
import { serializeAiCommentary } from '../ai/commentaryService.js';
import type { InningsSummaryService } from '../ai/inningsSummaryService.js';
import {
  getMatchSummary,
  serializeBallRecord,
  type LiveMatchEngine,
} from '../engine/matchEngine.js';
import { requireAdmin, type createRequireAuth } from '../middleware/auth.js';

export interface MatchesRouterOptions {
  prisma: PrismaClient;
  engine: LiveMatchEngine;
  inningsSummaryService: InningsSummaryService;
  requireAuth: ReturnType<typeof createRequireAuth>;
  replayBatchSize?: number;
}

const DEFAULT_REPLAY_BATCH_SIZE = 500;

export function createMatchesRouter(options: MatchesRouterOptions): Router {
  const { prisma, engine, inningsSummaryService, requireAuth } = options;
  const replayBatchSize = Math.max(1, options.replayBatchSize ?? DEFAULT_REPLAY_BATCH_SIZE);
  const router = Router();

  router.get('/matches', async (_req, res) => {
    const matches = await prisma.match.findMany({
      orderBy: { createdAt: 'asc' },
      select: { id: true },
    });

    const summaries = await Promise.all(matches.map((m) => getMatchSummary(prisma, m.id)));
    res.status(200).json({
      matches: summaries.filter((item) => item !== null),
    });
  });

  router.get('/matches/:id', async (req, res) => {
    const idParam = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const parsedId = matchIdParamSchema.safeParse({ id: idParam });
    if (!parsedId.success) {
      res.status(400).json({
        error: 'INVALID_MATCH_ID',
        message: parsedId.error.issues.map((i) => i.message).join('; '),
      });
      return;
    }

    const summary = await getMatchSummary(prisma, parsedId.data.id);
    if (!summary) {
      res.status(404).json({
        error: 'MATCH_NOT_FOUND',
        message: `Match "${parsedId.data.id}" not found`,
      });
      return;
    }

    res.status(200).json({ match: summary });
  });

  router.get('/matches/:id/balls', async (req, res) => {
    const idParam = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const parsedId = matchIdParamSchema.safeParse({ id: idParam });
    if (!parsedId.success) {
      res.status(400).json({
        error: 'INVALID_MATCH_ID',
        message: parsedId.error.issues.map((i) => i.message).join('; '),
      });
      return;
    }

    const rawSince = Array.isArray(req.query.since) ? req.query.since[0] : req.query.since;
    const parsedQuery = sinceQuerySchema.safeParse({ since: rawSince });
    if (!parsedQuery.success) {
      res.status(400).json({
        error: 'INVALID_QUERY',
        message: parsedQuery.error.issues.map((i) => i.message).join('; '),
      });
      return;
    }

    const match = await prisma.match.findUnique({
      where: { id: parsedId.data.id },
      select: { id: true },
    });

    if (!match) {
      res.status(404).json({
        error: 'MATCH_NOT_FOUND',
        message: `Match "${parsedId.data.id}" not found`,
      });
      return;
    }

    // Stream complete replay in bounded internal cursor batches so we never silently
    // omit missed balls AND never buffer unbounded rows into Node RAM.
    res.status(200);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.write('{"balls":[');

    let cursorSeq = parsedQuery.data.since;
    let firstItem = true;

    while (!req.destroyed && !res.writableEnded) {
      const batch = await prisma.ball.findMany({
        where: {
          matchId: parsedId.data.id,
          seq: { gt: cursorSeq },
        },
        include: {
          aiCommentary: true,
        },
        orderBy: { seq: 'asc' },
        take: replayBatchSize,
      });

      if (batch.length === 0) {
        break;
      }

      let chunk = '';
      for (const row of batch) {
        if (!firstItem) {
          chunk += ',';
        }
        firstItem = false;
        chunk += JSON.stringify(serializeBallRecord(row));
        cursorSeq = row.seq;
      }

      if (req.destroyed || res.writableEnded) {
        return;
      }

      const canContinue = res.write(chunk);
      if (!canContinue) {
        await new Promise<void>((resolve) => {
          res.once('drain', resolve);
          res.once('close', resolve);
        });
      }

      if (batch.length < replayBatchSize) {
        break;
      }
    }

    if (!req.destroyed && !res.writableEnded) {
      res.end(']}');
    }
  });

  router.get('/matches/:id/commentary', async (req, res) => {
    const idParam = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const parsedId = matchIdParamSchema.safeParse({ id: idParam });
    if (!parsedId.success) {
      res.status(400).json({
        error: 'INVALID_MATCH_ID',
        message: parsedId.error.issues.map((i) => i.message).join('; '),
      });
      return;
    }

    const rawSince = Array.isArray(req.query.since) ? req.query.since[0] : req.query.since;
    const parsedQuery = sinceQuerySchema.safeParse({ since: rawSince });
    if (!parsedQuery.success) {
      res.status(400).json({
        error: 'INVALID_QUERY',
        message: parsedQuery.error.issues.map((i) => i.message).join('; '),
      });
      return;
    }

    const match = await prisma.match.findUnique({
      where: { id: parsedId.data.id },
      select: { id: true },
    });
    if (!match) {
      res.status(404).json({
        error: 'MATCH_NOT_FOUND',
        message: `Match "${parsedId.data.id}" not found`,
      });
      return;
    }

    res.status(200);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.write('{"commentary":[');

    let cursorSeq = parsedQuery.data.since;
    let firstItem = true;

    while (!req.destroyed && !res.writableEnded) {
      const batch = await prisma.aICommentary.findMany({
        where: {
          matchId: parsedId.data.id,
          seq: { gt: cursorSeq },
        },
        orderBy: { seq: 'asc' },
        take: replayBatchSize,
      });

      if (batch.length === 0) {
        break;
      }

      let chunk = '';
      for (const row of batch) {
        if (!firstItem) {
          chunk += ',';
        }
        firstItem = false;
        chunk += JSON.stringify(serializeAiCommentary(row));
        cursorSeq = row.seq;
      }

      if (req.destroyed || res.writableEnded) {
        return;
      }

      const canContinue = res.write(chunk);
      if (!canContinue) {
        await new Promise<void>((resolve) => {
          res.once('drain', resolve);
          res.once('close', resolve);
        });
      }

      if (batch.length < replayBatchSize) {
        break;
      }
    }

    if (!req.destroyed && !res.writableEnded) {
      res.end(']}');
    }
  });

  router.get('/matches/:id/summaries', async (req, res) => {
    const idParam = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const parsedId = matchIdParamSchema.safeParse({ id: idParam });
    if (!parsedId.success) {
      res.status(400).json({
        error: 'INVALID_MATCH_ID',
        message: parsedId.error.issues.map((i) => i.message).join('; '),
      });
      return;
    }

    const rawLimit = Array.isArray(req.query.limit) ? req.query.limit[0] : req.query.limit;
    const parsedQuery = summariesQuerySchema.safeParse({ limit: rawLimit });
    if (!parsedQuery.success) {
      res.status(400).json({
        error: 'INVALID_QUERY',
        message: parsedQuery.error.issues.map((i) => i.message).join('; '),
      });
      return;
    }

    const match = await prisma.match.findUnique({
      where: { id: parsedId.data.id },
      select: { id: true },
    });
    if (!match) {
      res.status(404).json({
        error: 'MATCH_NOT_FOUND',
        message: `Match "${parsedId.data.id}" not found`,
      });
      return;
    }

    const summaries = await inningsSummaryService.getMatchSummaries(
      parsedId.data.id,
      parsedQuery.data.limit,
    );
    res.status(200).json({
      matchId: parsedId.data.id,
      summaries,
    });
  });

  router.post('/matches/:id/simulate', requireAuth, requireAdmin, async (req, res) => {
    const idParam = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const parsedId = matchIdParamSchema.safeParse({ id: idParam });
    if (!parsedId.success) {
      res.status(400).json({
        error: 'INVALID_MATCH_ID',
        message: parsedId.error.issues.map((i) => i.message).join('; '),
      });
      return;
    }

    const rawBody =
      req.body && typeof req.body === 'object' && Object.keys(req.body as object).length > 0
        ? req.body
        : undefined;
    const parsedBody = simulateBodySchema.safeParse(rawBody);
    if (!parsedBody.success) {
      res.status(400).json({
        error: 'VALIDATION_ERROR',
        message: parsedBody.error.issues
          .map((i) => `${i.path.join('.') || 'body'}: ${i.message}`)
          .join('; '),
      });
      return;
    }

    if (parsedId.data.id !== engine.getMatchId()) {
      res.status(404).json({
        error: 'MATCH_NOT_FOUND',
        message: `Match "${parsedId.data.id}" is not active on this simulator.`,
      });
      return;
    }

    const count = parsedBody.data?.count ?? 1;
    const balls = await engine.simulateManual(count);
    res.status(200).json({
      simulated: balls.length,
      ball: balls[balls.length - 1] ?? null,
      balls,
    });
  });

  return router;
}
