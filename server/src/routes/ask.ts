import { Router } from 'express';
import { askMatchBodySchema, matchIdParamSchema } from '../../../shared/src/schemas.js';
import type { AskMatchService } from '../ai/askMatchService.js';
import {
  createIpRateLimitMiddleware,
  type RollingWindowRateLimiter,
} from '../middleware/rateLimiter.js';

export interface AskRouterOptions {
  askMatchService: AskMatchService;
  askRateLimiter: RollingWindowRateLimiter;
}

export function createAskRouter(options: AskRouterOptions): Router {
  const { askMatchService, askRateLimiter } = options;
  const router = Router();

  const askRateLimit = createIpRateLimitMiddleware({
    limiter: askRateLimiter,
    errorCode: 'ASK_RATE_LIMITED',
    message: 'Too many Ask the Match requests. Please wait a moment and try again.',
  });

  router.post('/matches/:id/ask', askRateLimit, async (req, res) => {
    const idParam = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const parsedId = matchIdParamSchema.safeParse({ id: idParam });
    if (!parsedId.success) {
      res.status(400).json({
        error: 'INVALID_MATCH_ID',
        message: parsedId.error.issues.map((i) => i.message).join('; '),
      });
      return;
    }

    const parsedBody = askMatchBodySchema.safeParse(req.body);
    if (!parsedBody.success) {
      res.status(400).json({
        error: 'VALIDATION_ERROR',
        message: parsedBody.error.issues
          .map((i) => `${i.path.join('.') || 'body'}: ${i.message}`)
          .join('; '),
      });
      return;
    }

    const result = await askMatchService.ask(parsedId.data.id, parsedBody.data.question);
    if (!result) {
      res.status(404).json({
        error: 'MATCH_NOT_FOUND',
        message: `Match "${parsedId.data.id}" not found.`,
      });
      return;
    }

    res.status(200).json(result);
  });

  return router;
}
