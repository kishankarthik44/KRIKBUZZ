import { Router } from 'express';
import type { PrismaClient } from '@prisma/client';

export interface HealthRouterOptions {
  prisma?: PrismaClient;
  getDiagnostics?: () => {
    simulatorRunning: boolean;
    wsClients: number;
    aiConfigured: boolean;
    aiProvider: string;
    commentaryQueueDepth: number;
  };
}

export function createHealthRouter(options: HealthRouterOptions = {}): Router {
  const router = Router();

  // Exact Phase 1 contract preserved: {"status":"ok"}
  router.get('/health', (_req, res) => {
    res.status(200).json({ status: 'ok' });
  });

  // Production readiness & operational telemetry probe
  router.get('/health/ready', async (_req, res) => {
    try {
      if (options.prisma) {
        await options.prisma.$queryRaw`SELECT 1`;
      }
      const diag = options.getDiagnostics?.();
      res.status(200).json({
        status: 'ready',
        database: 'connected',
        uptimeSec: Math.round(process.uptime()),
        ...(diag ? { runtime: diag } : {}),
      });
    } catch {
      res.status(503).json({
        status: 'degraded',
        database: 'unreachable',
      });
    }
  });

  return router;
}
