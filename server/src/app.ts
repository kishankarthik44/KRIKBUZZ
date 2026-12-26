import fs from 'node:fs';
import path from 'node:path';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import type { PrismaClient } from '@prisma/client';
import type { AskMatchService } from './ai/askMatchService.js';
import type { InningsSummaryService } from './ai/inningsSummaryService.js';
import type { LiveMatchEngine } from './engine/matchEngine.js';
import { createRequireAuth } from './middleware/auth.js';
import type { RollingWindowRateLimiter } from './middleware/rateLimiter.js';
import { createAskRouter } from './routes/ask.js';
import { createAuthRouter } from './routes/auth.js';
import { createChatRouter, type ChatBroadcaster } from './routes/chat.js';
import { createHealthRouter } from './routes/health.js';
import { createMatchesRouter } from './routes/matches.js';
import { createPredictionsRouter } from './routes/predictions.js';
import type { ModerationService } from './services/moderation.js';

export interface CreateAppOptions {
  prisma: PrismaClient;
  engine: LiveMatchEngine;
  broadcaster: ChatBroadcaster;
  askMatchService: AskMatchService;
  inningsSummaryService: InningsSummaryService;
  jwtSecret: string;
  jwtExpiresIn: string;
  authRateLimiter: RollingWindowRateLimiter;
  chatRateLimiter: RollingWindowRateLimiter;
  askRateLimiter: RollingWindowRateLimiter;
  moderationService: ModerationService;
  moderationMeta: { provider: string; isAiModerated: boolean };
  getReadinessDiagnostics?: () => {
    simulatorRunning: boolean;
    wsClients: number;
    aiConfigured: boolean;
    aiProvider: string;
    commentaryQueueDepth: number;
  };
  replayBatchSize?: number;
  staticClientDir?: string;
}

export function createApp(options: CreateAppOptions): Express {
  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  // Baseline security headers & microphone allowance for Voice Ask the Match
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'microphone=(self)');
    next();
  });

  // Never allow browsers, proxies, or Service Workers to cache sensitive auth or private endpoints
  app.use('/api/auth', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store, private');
    next();
  });
  app.use('/api/matches/:id/predictions/me', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store, private');
    next();
  });

  app.use(express.json({ limit: '256kb' }));

  const requireAuth = createRequireAuth(options.prisma, options.jwtSecret);

  // REST API routes
  app.use(
    '/api',
    createHealthRouter({
      prisma: options.prisma,
      getDiagnostics: options.getReadinessDiagnostics,
    }),
  );
  app.use(
    '/api',
    createAuthRouter({
      prisma: options.prisma,
      jwtSecret: options.jwtSecret,
      jwtExpiresIn: options.jwtExpiresIn,
      requireAuth,
      authRateLimiter: options.authRateLimiter,
    }),
  );
  app.use(
    '/api',
    createMatchesRouter({
      prisma: options.prisma,
      engine: options.engine,
      inningsSummaryService: options.inningsSummaryService,
      requireAuth,
      replayBatchSize: options.replayBatchSize,
    }),
  );
  app.use(
    '/api',
    createPredictionsRouter({
      prisma: options.prisma,
      requireAuth,
    }),
  );
  app.use(
    '/api',
    createChatRouter({
      prisma: options.prisma,
      requireAuth,
      broadcaster: options.broadcaster,
      moderationService: options.moderationService,
      moderationMeta: options.moderationMeta,
      chatRateLimiter: options.chatRateLimiter,
    }),
  );
  app.use(
    '/api',
    createAskRouter({
      askMatchService: options.askMatchService,
      askRateLimiter: options.askRateLimiter,
    }),
  );

  // Unknown API routes return clean JSON 404
  app.use('/api', (_req, res) => {
    res.status(404).json({
      error: 'NOT_FOUND',
      message: 'API endpoint not found',
    });
  });

  // Serve built production frontend from the same Node service when available
  const clientDistDir =
    options.staticClientDir ?? path.resolve(process.cwd(), 'dist', 'client');
  const indexHtmlPath = path.join(clientDistDir, 'index.html');

  if (fs.existsSync(indexHtmlPath)) {
    app.use(express.static(clientDistDir));
    app.get(/^(?!\/api(?:\/|$)|\/ws(?:\/|$)).*/, (_req, res) => {
      res.sendFile(indexHtmlPath);
    });
  } else {
    app.get('/', (_req, res) => {
      res.status(200).json({
        service: 'Krikbuzz Live API',
        status: 'ok',
        hint: 'Run `npm run build` for production frontend assets or open Vite dev server on http://localhost:5173',
      });
    });
  }

  // Handle malformed JSON request bodies cleanly with 400 instead of 500
  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (
      err instanceof SyntaxError &&
      'status' in err &&
      (err as { status?: number }).status === 400
    ) {
      res.status(400).json({
        error: 'INVALID_JSON',
        message: 'Request body must be valid JSON.',
      });
      return;
    }
    next(err);
  });

  // Centralized error handler
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error('[HTTP] Unhandled error:', err);
    res.status(500).json({
      error: 'INTERNAL_SERVER_ERROR',
      message: 'An unexpected error occurred',
    });
  });

  return app;
}
