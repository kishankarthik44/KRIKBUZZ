import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { pathToFileURL } from 'node:url';
import type { PrismaClient } from '@prisma/client';
import { AskMatchService } from './ai/askMatchService.js';
import { AiCommentaryService } from './ai/commentaryService.js';
import { InningsSummaryService } from './ai/inningsSummaryService.js';
import {
  createLlmProviderFromConfig,
  ResilientLlmClient,
  UnconfiguredLlmProvider,
  type LlmProvider,
} from './ai/llmProvider.js';
import { createApp } from './app.js';
import { loadConfig, type AppConfig } from './config.js';
import { hashMatchLockKey, PostgresAdvisoryLock } from './db/advisoryLock.js';
import { createPrismaClient } from './db/prisma.js';
import { LiveMatchEngine } from './engine/matchEngine.js';
import { RollingWindowRateLimiter } from './middleware/rateLimiter.js';
import {
  LlmChatModerationService,
  type ModerationService,
} from './services/moderation.js';
import { LiveWsHub } from './ws/wsHub.js';

export interface RunningServer {
  httpServer: http.Server;
  prisma: PrismaClient;
  wsHub: LiveWsHub;
  engine: LiveMatchEngine;
  llmClient: ResilientLlmClient;
  commentaryService: AiCommentaryService;
  askMatchService: AskMatchService;
  inningsSummaryService: InningsSummaryService;
  config: AppConfig;
  authRateLimiter: RollingWindowRateLimiter;
  chatRateLimiter: RollingWindowRateLimiter;
  askRateLimiter: RollingWindowRateLimiter;
  port: number;
  baseUrl: string;
  wsBaseUrl: string;
  close: () => Promise<void>;
}

export interface StartServerOptions {
  config?: Partial<AppConfig>;
  prisma?: PrismaClient;
  autoStartEngine?: boolean;
  useAdvisoryLock?: boolean;
  oversPerInnings?: number;
  staticClientDir?: string;
  llmProvider?: LlmProvider;
  llmMaxRetries?: number;
  llmBaseRetryDelayMs?: number;
  commentaryBatchWindowMs?: number;
  commentaryQueueMax?: number;
  commentaryCacheEnabled?: boolean;
  replayBatchSize?: number;
  enableAiBackgroundWorkers?: boolean;
  moderationService?: ModerationService;
  authRateLimiter?: RollingWindowRateLimiter;
  chatRateLimiter?: RollingWindowRateLimiter;
  askRateLimiter?: RollingWindowRateLimiter;
}

export async function startServer(options: StartServerOptions = {}): Promise<RunningServer> {
  const baseConfig = loadConfig();
  const config: AppConfig = {
    ...baseConfig,
    ...options.config,
  };

  const ownsPrisma = !options.prisma;
  const prisma = options.prisma ?? createPrismaClient(config.DATABASE_URL);
  await prisma.$connect();

  const wsHub = new LiveWsHub({
    prisma,
    replayBatchSize: options.replayBatchSize,
  });

  const advisoryLock =
    options.useAdvisoryLock === false
      ? undefined
      : new PostgresAdvisoryLock(config.DATABASE_URL, hashMatchLockKey(config.DEMO_MATCH_ID));

  const engine = new LiveMatchEngine({
    prisma,
    broadcaster: wsHub,
    matchId: config.DEMO_MATCH_ID,
    intervalMs: config.BALL_INTERVAL_MS,
    oversPerInnings: options.oversPerInnings,
    advisoryLock,
  });

  await engine.ensureInitialized();

  // Never accidentally send live billable LLM traffic during Vitest automated suites
  // unless a test explicitly supplies an injected provider (mock or live).
  const llmProvider =
    options.llmProvider ??
    (process.env.VITEST === 'true'
      ? new UnconfiguredLlmProvider()
      : createLlmProviderFromConfig(config));
  const llmClient = new ResilientLlmClient({
    provider: llmProvider,
    defaultTimeoutMs: config.AI_TIMEOUT_MS,
    maxRetries: options.llmMaxRetries ?? config.AI_MAX_RETRIES,
    maxConcurrency: config.AI_MAX_CONCURRENCY,
    baseRetryDelayMs: options.llmBaseRetryDelayMs,
  });

  const commentaryService = new AiCommentaryService({
    prisma,
    llmClient,
    broadcaster: wsHub,
    maxQueueSize: options.commentaryQueueMax ?? config.AI_COMMENTARY_QUEUE_MAX,
    batchSize: config.AI_COMMENTARY_BATCH_SIZE,
    batchWindowMs: options.commentaryBatchWindowMs ?? config.AI_COMMENTARY_BATCH_WINDOW_MS,
    cacheEnabled: options.commentaryCacheEnabled ?? config.AI_COMMENTARY_CACHE_ENABLED,
    timeoutMs: config.AI_TIMEOUT_MS,
  });

  const askMatchService = new AskMatchService(prisma, llmClient, config.AI_TIMEOUT_MS);

  const inningsSummaryService = new InningsSummaryService(
    prisma,
    llmClient,
    wsHub,
    config.AI_TIMEOUT_MS,
  );

  // Wire decoupled non-blocking async hooks (never block ball delivery or innings transition).
  if (options.enableAiBackgroundWorkers !== false) {
    engine.onBallCommitted((event) => {
      commentaryService.enqueueBallEvent(event);
    });
    engine.onInningsSummaryCreated((summaryId) => {
      void inningsSummaryService.generateForSummaryId(summaryId);
    });
  }

  const authRateLimiter =
    options.authRateLimiter ??
    new RollingWindowRateLimiter(config.AUTH_RATE_LIMIT_MAX, config.AUTH_RATE_LIMIT_WINDOW_MS);

  const chatRateLimiter =
    options.chatRateLimiter ?? new RollingWindowRateLimiter(5, 10_000);

  const askRateLimiter =
    options.askRateLimiter ??
    new RollingWindowRateLimiter(config.ASK_RATE_LIMIT_MAX, config.ASK_RATE_LIMIT_WINDOW_MS);

  const moderationService =
    options.moderationService ??
    new LlmChatModerationService(llmClient, config.AI_MODERATION_TIMEOUT_MS);

  const moderationMeta = options.moderationService
    ? { provider: 'custom-moderation', isAiModerated: llmClient.isConfigured }
    : {
      provider: llmClient.isConfigured ? llmClient.providerName : 'unconfigured',
      isAiModerated: llmClient.isConfigured,
    };

  const app = createApp({
    prisma,
    engine,
    broadcaster: wsHub,
    askMatchService,
    inningsSummaryService,
    jwtSecret: config.JWT_SECRET,
    jwtExpiresIn: config.JWT_EXPIRES_IN,
    authRateLimiter,
    chatRateLimiter,
    askRateLimiter,
    moderationService,
    moderationMeta,
    getReadinessDiagnostics: () => ({
      simulatorRunning: engine.isRunning(),
      wsClients: wsHub.getClientCount(),
      aiConfigured: llmClient.isConfigured,
      aiProvider: llmClient.providerName,
      commentaryQueueDepth: commentaryService.getQueueDepth(),
    }),
    replayBatchSize: options.replayBatchSize,
    staticClientDir: options.staticClientDir,
  });

  const httpServer = http.createServer(app);

  httpServer.on('upgrade', (req, socket, head) => {
    wsHub.handleUpgrade(req, socket, head);
  });

  const host = process.env.HOST ?? '0.0.0.0';
  await new Promise<void>((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(config.PORT, host, () => {
      httpServer.off('error', reject);
      resolve();
    });
  });

  const address = httpServer.address() as AddressInfo;
  const boundPort = address.port;
  const baseUrl = `http://127.0.0.1:${boundPort}`;
  const wsBaseUrl = `ws://127.0.0.1:${boundPort}`;

  if (options.autoStartEngine !== false) {
    await engine.start();
    if (options.enableAiBackgroundWorkers !== false) {
      void commentaryService.recoverPending(config.DEMO_MATCH_ID).catch((err) => {
        console.error('[AiCommentaryService] Startup recovery failed:', err);
      });
      void inningsSummaryService.recoverPendingSummaries(config.DEMO_MATCH_ID).catch((err) => {
        console.error('[InningsSummaryService] Startup recovery failed:', err);
      });
    }
  }

  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    await engine.stop();
    await commentaryService.stop();
    await inningsSummaryService.stop();
    await wsHub.close();
    await new Promise<void>((resolve) => {
      httpServer.close(() => resolve());
      // Immediately tear down idle HTTP/1.1 keep-alive connections on shutdown.
      if (typeof httpServer.closeAllConnections === 'function') {
        httpServer.closeAllConnections();
      }
    });
    if (ownsPrisma) {
      await prisma.$disconnect();
    }
  };

  return {
    httpServer,
    prisma,
    wsHub,
    engine,
    llmClient,
    commentaryService,
    askMatchService,
    inningsSummaryService,
    config,
    authRateLimiter,
    chatRateLimiter,
    askRateLimiter,
    port: boundPort,
    baseUrl,
    wsBaseUrl,
    close,
  };
}

// Run directly when executed as entrypoint
const isDirectEntry =
  process.argv[1] !== undefined && pathToFileURL(process.argv[1]).href === import.meta.url;

if (isDirectEntry) {
  startServer()
    .then((server) => {
      console.log(`[Krikbuzz Live] Server listening on ${server.baseUrl}`);
      console.log(`[Krikbuzz Live] REST API: ${server.baseUrl}/api/health`);
      console.log(`[Krikbuzz Live] WebSocket: ${server.wsBaseUrl}/ws?matchId=demo`);
      console.log(
        `[Krikbuzz Live] AI Provider: ${server.llmClient.isConfigured
          ? `${server.llmClient.providerName} (${server.llmClient.model})`
          : 'unconfigured (commentary/ask/summary use verified deterministic fallbacks; AI chat moderation fails safely with HTTP 503)'
        }`,
      );

      const shutdown = async (signal: string) => {
        console.log(`\n[Krikbuzz Live] Received ${signal}, shutting down gracefully...`);
        await server.close();
        process.exit(0);
      };

      process.on('SIGINT', () => void shutdown('SIGINT'));
      process.on('SIGTERM', () => void shutdown('SIGTERM'));
    })
    .catch((error) => {
      console.error('[Krikbuzz Live] Fatal startup error:', error);
      process.exit(1);
    });
}
