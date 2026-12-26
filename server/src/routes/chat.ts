import { Router } from 'express';
import type { PrismaClient } from '@prisma/client';
import {
  chatHistoryQuerySchema,
  createChatBodySchema,
  matchIdParamSchema,
} from '../../../shared/src/schemas.js';
import type { ChatMessageRecord, WsChatMessage } from '../../../shared/src/types.js';
import type { AuthenticatedRequest } from '../middleware/auth.js';
import type { RollingWindowRateLimiter } from '../middleware/rateLimiter.js';
import { normalizeRole } from '../services/authService.js';
import {
  ModerationUnavailableError,
  type ModerationService,
} from '../services/moderation.js';

export interface ChatBroadcaster {
  publishMatchEvent(matchId: string, event: WsChatMessage): void;
}

export interface ChatRouterOptions {
  prisma: PrismaClient;
  requireAuth: ReturnType<typeof import('../middleware/auth.js').createRequireAuth>;
  broadcaster: ChatBroadcaster;
  moderationService: ModerationService;
  moderationMeta: { provider: string; isAiModerated: boolean };
  chatRateLimiter: RollingWindowRateLimiter;
}

export function createChatRouter(options: ChatRouterOptions): Router {
  const { prisma, requireAuth, broadcaster, moderationService, moderationMeta, chatRateLimiter } =
    options;
  const router = Router();

  router.get('/matches/:id/chat', async (req, res) => {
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
    const parsedQuery = chatHistoryQuerySchema.safeParse({ limit: rawLimit });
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
        message: `Match "${parsedId.data.id}" not found.`,
      });
      return;
    }

    const rows = await prisma.chatMessage.findMany({
      where: { matchId: parsedId.data.id },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: parsedQuery.data.limit,
      include: {
        user: {
          select: {
            id: true,
            displayName: true,
            role: true,
          },
        },
        matchCycle: {
          select: {
            cycleNumber: true,
          },
        },
      },
    });

    const messages: ChatMessageRecord[] = rows.reverse().map((row) => ({
      id: row.id,
      matchId: row.matchId,
      cycleNumber: row.matchCycle?.cycleNumber ?? null,
      userId: row.userId,
      userName: row.user.displayName,
      userRole: normalizeRole(row.user.role),
      text: row.content,
      createdAt: row.createdAt.toISOString(),
    }));

    res.status(200).json({
      matchId: parsedId.data.id,
      messages,
      moderationNotice: moderationMeta,
    });
  });

  router.post('/matches/:id/chat', requireAuth, async (req: AuthenticatedRequest, res) => {
    const idParam = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const parsedId = matchIdParamSchema.safeParse({ id: idParam });
    if (!parsedId.success) {
      res.status(400).json({
        error: 'INVALID_MATCH_ID',
        message: parsedId.error.issues.map((i) => i.message).join('; '),
      });
      return;
    }

    const parsedBody = createChatBodySchema.safeParse(req.body);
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

    const match = await prisma.match.findUnique({
      where: { id: parsedId.data.id },
      select: { id: true, activeCycleId: true, currentCycleNumber: true },
    });
    if (!match) {
      res.status(404).json({
        error: 'MATCH_NOT_FOUND',
        message: `Match "${parsedId.data.id}" not found.`,
      });
      return;
    }

    // 1. Check rolling 10-second rate limit (max 5 messages per authenticated user).
    const preCheck = chatRateLimiter.peek(authUser.id);
    if (!preCheck.allowed) {
      const retrySeconds = Math.max(1, Math.ceil(preCheck.retryAfterMs / 1000));
      res.setHeader('Retry-After', String(retrySeconds));
      res.status(429).json({
        error: 'CHAT_RATE_LIMITED',
        message: 'Rate limit exceeded: maximum 5 chat messages per 10 seconds.',
        retryAfterMs: preCheck.retryAfterMs,
      });
      return;
    }

    // 2. Run moderation strictly BEFORE persistence and broadcasting.
    // Fail safely with HTTP 503 if AI moderation provider is unavailable.
    let decision;
    try {
      decision = await moderationService.moderateMessage(parsedBody.data.text);
    } catch (error) {
      if (error instanceof ModerationUnavailableError) {
        res.status(503).json({
          error: error.code,
          message: error.message,
        });
        return;
      }
      res.status(503).json({
        error: 'MODERATION_UNAVAILABLE',
        message: 'Chat moderation is temporarily unavailable. Please try again shortly.',
      });
      return;
    }

    if (!decision.allowed) {
      res.status(422).json({
        error: 'MESSAGE_MODERATION_BLOCKED',
        message: decision.reason ?? 'Message blocked by content moderation.',
        moderation: {
          provider: decision.provider,
          isAiModerated: decision.isAiModerated,
          category: decision.category,
        },
      });
      return;
    }

    // 3. Atomically consume rate-limit slot before DB write (handles parallel bursts).
    const consumed = chatRateLimiter.consume(authUser.id);
    if (!consumed.allowed) {
      const retrySeconds = Math.max(1, Math.ceil(consumed.retryAfterMs / 1000));
      res.setHeader('Retry-After', String(retrySeconds));
      res.status(429).json({
        error: 'CHAT_RATE_LIMITED',
        message: 'Rate limit exceeded: maximum 5 chat messages per 10 seconds.',
        retryAfterMs: consumed.retryAfterMs,
      });
      return;
    }

    // 4. Persist message in PostgreSQL before broadcasting.
    const created = await prisma.chatMessage.create({
      data: {
        matchId: match.id,
        matchCycleId: match.activeCycleId,
        userId: authUser.id,
        content: parsedBody.data.text,
      },
    });

    const message: ChatMessageRecord = {
      id: created.id,
      matchId: match.id,
      cycleNumber: match.currentCycleNumber,
      userId: authUser.id,
      userName: authUser.name,
      userRole: authUser.role,
      text: created.content,
      createdAt: created.createdAt.toISOString(),
    };

    // 5. Fan out over existing match WebSocket room.
    broadcaster.publishMatchEvent(match.id, {
      type: 'chat',
      matchId: match.id,
      message,
    });

    res.status(201).json({
      message,
      moderation: {
        provider: decision.provider,
        isAiModerated: decision.isAiModerated,
      },
    });
  });

  return router;
}
