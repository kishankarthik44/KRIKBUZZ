import { Router } from 'express';
import type { PrismaClient } from '@prisma/client';
import {
  createPredictionBodySchema,
  matchIdParamSchema,
} from '../../../shared/src/schemas.js';
import type { AuthenticatedRequest } from '../middleware/auth.js';
import {
  getMatchLeaderboard,
  getUserMatchPredictions,
  PredictionError,
  submitPrediction,
} from '../services/predictionService.js';

export interface PredictionsRouterOptions {
  prisma: PrismaClient;
  requireAuth: ReturnType<typeof import('../middleware/auth.js').createRequireAuth>;
}

export function createPredictionsRouter(options: PredictionsRouterOptions): Router {
  const { prisma, requireAuth } = options;
  const router = Router();

  router.post('/matches/:id/predictions', requireAuth, async (req: AuthenticatedRequest, res) => {
    const idParam = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const parsedId = matchIdParamSchema.safeParse({ id: idParam });
    if (!parsedId.success) {
      res.status(400).json({
        error: 'INVALID_MATCH_ID',
        message: parsedId.error.issues.map((i) => i.message).join('; '),
      });
      return;
    }

    const parsedBody = createPredictionBodySchema.safeParse(req.body);
    if (!parsedBody.success) {
      res.status(400).json({
        error: 'VALIDATION_ERROR',
        message: parsedBody.error.issues
          .map((i) => `${i.path.join('.') || 'body'}: ${i.message}`)
          .join('; '),
      });
      return;
    }

    const authUser = req.authUser;
    if (!authUser) {
      res.status(401).json({
        error: 'UNAUTHORIZED',
        message: 'Authentication required.',
      });
      return;
    }

    try {
      const prediction = await submitPrediction(prisma, {
        matchId: parsedId.data.id,
        userId: authUser.id,
        innings: parsedBody.data.innings,
        over: parsedBody.data.over,
        bucket: parsedBody.data.bucket,
      });

      res.status(201).json({ prediction });
    } catch (error) {
      if (error instanceof PredictionError) {
        res.status(error.statusCode).json({
          error: error.code,
          message: error.message,
        });
        return;
      }
      throw error;
    }
  });

  router.get('/matches/:id/predictions/me', requireAuth, async (req: AuthenticatedRequest, res) => {
    const idParam = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const parsedId = matchIdParamSchema.safeParse({ id: idParam });
    if (!parsedId.success) {
      res.status(400).json({
        error: 'INVALID_MATCH_ID',
        message: parsedId.error.issues.map((i) => i.message).join('; '),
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
        message: `Match "${parsedId.data.id}" not found.`,
      });
      return;
    }

    const authUser = req.authUser;
    if (!authUser) {
      res.status(401).json({ error: 'UNAUTHORIZED', message: 'Authentication required.' });
      return;
    }

    const predictions = await getUserMatchPredictions(prisma, parsedId.data.id, authUser.id);
    res.status(200).json({ predictions });
  });

  router.get('/matches/:id/leaderboard', async (req, res) => {
    const idParam = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const parsedId = matchIdParamSchema.safeParse({ id: idParam });
    if (!parsedId.success) {
      res.status(400).json({
        error: 'INVALID_MATCH_ID',
        message: parsedId.error.issues.map((i) => i.message).join('; '),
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
        message: `Match "${parsedId.data.id}" not found.`,
      });
      return;
    }

    const leaderboard = await getMatchLeaderboard(prisma, parsedId.data.id);
    res.status(200).json({
      matchId: parsedId.data.id,
      scope: 'all_cycles',
      leaderboard,
    });
  });

  return router;
}
