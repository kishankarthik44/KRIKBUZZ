import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import type { PrismaClient } from '@prisma/client';
import { WebSocket, WebSocketServer } from 'ws';
import { wsQuerySchema } from '../../../shared/src/schemas.js';
import type {
  BallEvent,
  WsChatMessage,
  WsCommentaryMessage,
  WsErrorMessage,
  WsInningsSummaryMessage,
  WsLeaderboardUpdateMessage,
  WsPredictionSettledMessage,
  WsSnapshotMessage,
} from '../../../shared/src/types.js';
import {
  getMatchSummary,
  serializeBallRecord,
  type BallBroadcaster,
} from '../engine/matchEngine.js';

interface ClientSession {
  ws: WebSocket;
  matchId: string;
  state: 'REPLAYING' | 'LIVE';
  lastSentSeq: number;
  buffer: BallEvent[];
  isAlive: boolean;
}

export interface WsHubOptions {
  prisma: PrismaClient;
  heartbeatIntervalMs?: number;
  replayBatchSize?: number;
  /**
   * Optional artificial delay (ms) during replay query — used only by automated
   * concurrency tests to force live balls to arrive mid-replay.
   */
  testReplayDelayMs?: number;
}

const DEFAULT_WS_REPLAY_BATCH_SIZE = 500;
const WS_BACKPRESSURE_HIGH_WATER_BYTES = 1_048_576;

export class LiveWsHub implements BallBroadcaster {
  private readonly wss: WebSocketServer;
  private readonly prisma: PrismaClient;
  private readonly rooms = new Map<string, Set<ClientSession>>();
  private readonly heartbeatTimer: NodeJS.Timeout;
  private readonly replayBatchSize: number;
  private testReplayDelayMs: number;

  constructor(options: WsHubOptions) {
    this.prisma = options.prisma;
    this.replayBatchSize = Math.max(1, options.replayBatchSize ?? DEFAULT_WS_REPLAY_BATCH_SIZE);
    this.testReplayDelayMs = options.testReplayDelayMs ?? 0;
    this.wss = new WebSocketServer({ noServer: true });

    const intervalMs = options.heartbeatIntervalMs ?? 30_000;
    this.heartbeatTimer = setInterval(() => {
      for (const clients of this.rooms.values()) {
        for (const session of clients) {
          if (!session.isAlive) {
            session.ws.terminate();
            this.removeSession(session);
            continue;
          }
          session.isAlive = false;
          if (session.ws.readyState === WebSocket.OPEN) {
            session.ws.ping();
          }
        }
      }
    }, intervalMs);
    this.heartbeatTimer.unref();
  }

  setTestReplayDelayMs(delayMs: number): void {
    this.testReplayDelayMs = Math.max(0, delayMs);
  }

  getClientCount(matchId?: string): number {
    if (matchId) {
      return this.rooms.get(matchId)?.size ?? 0;
    }
    let total = 0;
    for (const set of this.rooms.values()) {
      total += set.size;
    }
    return total;
  }

  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    const baseUrl = `http://${req.headers.host ?? 'localhost'}`;
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(req.url ?? '/', baseUrl);
    } catch {
      socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
      socket.destroy();
      return;
    }

    if (parsedUrl.pathname !== '/ws') {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
      socket.destroy();
      return;
    }

    this.wss.handleUpgrade(req, socket, head, (ws) => {
      void this.onConnection(ws, parsedUrl);
    });
  }

  private async onConnection(ws: WebSocket, parsedUrl: URL): Promise<void> {
    const rawParams = {
      matchId: parsedUrl.searchParams.get('matchId') ?? undefined,
      since: parsedUrl.searchParams.get('since') ?? undefined,
    };

    const parsed = wsQuerySchema.safeParse(rawParams);
    if (!parsed.success) {
      const errMsg: WsErrorMessage = {
        type: 'error',
        code: 'INVALID_QUERY',
        message: parsed.error.issues.map((i) => i.message).join('; '),
      };
      this.safeSend(ws, JSON.stringify(errMsg));
      ws.close(1008, 'Invalid query parameters');
      return;
    }

    const { matchId, since } = parsed.data;

    // STEP 1: Register client in REPLAYING state BEFORE querying PostgreSQL.
    // Any live ball published while the DB query is running will be captured
    // in `session.buffer` instead of being dropped or sent out of order.
    const session: ClientSession = {
      ws,
      matchId,
      state: 'REPLAYING',
      lastSentSeq: since ?? 0,
      buffer: [],
      isAlive: true,
    };

    this.addSession(session);

    ws.on('pong', () => {
      session.isAlive = true;
    });

    ws.on('close', () => {
      this.removeSession(session);
    });

    ws.on('error', () => {
      this.removeSession(session);
    });

    try {
      const matchExists = await this.prisma.match.findUnique({
        where: { id: matchId },
        select: { id: true },
      });

      if (!matchExists) {
        const errMsg: WsErrorMessage = {
          type: 'error',
          code: 'MATCH_NOT_FOUND',
          message: `Match "${matchId}" was not found`,
        };
        this.safeSend(ws, JSON.stringify(errMsg));
        ws.close(1008, 'Match not found');
        this.removeSession(session);
        return;
      }

      if (this.testReplayDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, this.testReplayDelayMs));
      }

      if (ws.readyState !== WebSocket.OPEN) {
        this.removeSession(session);
        return;
      }

      if (since !== undefined) {
        // STEP 2A: Explicit replay mode (/ws?matchId=demo&since=<seq>).
        // Fetch every missed delivery strictly after `since` in ascending order.
        await this.replayAndTransitionToLive(session, since);
      } else {
        // STEP 2B: Fresh join without `since`.
        // Send a snapshot of current state + recent balls, then seamlessly drain any
        // live deliveries buffered during the snapshot query.
        const summary = await getMatchSummary(this.prisma, matchId);
        if (!summary || ws.readyState !== WebSocket.OPEN) {
          this.removeSession(session);
          return;
        }

        const snapshotMsg: WsSnapshotMessage = {
          type: 'snapshot',
          matchId,
          currentSeq: summary.currentSeq,
          match: summary,
          timestamp: new Date().toISOString(),
        };
        this.safeSend(ws, JSON.stringify(snapshotMsg));
        session.lastSentSeq = summary.currentSeq;

        await this.drainBufferAndActivateLive(session);
      }
    } catch (error) {
      console.error('[WsHub] Connection initialization error:', error);
      if (ws.readyState === WebSocket.OPEN) {
        const errMsg: WsErrorMessage = {
          type: 'error',
          code: 'INTERNAL_ERROR',
          message: 'Failed to initialize live stream',
        };
        this.safeSend(ws, JSON.stringify(errMsg));
        ws.close(1011, 'Internal server error');
      }
      this.removeSession(session);
    }
  }

  private async waitForSocketDrain(ws: WebSocket): Promise<void> {
    if (ws.readyState !== WebSocket.OPEN || ws.bufferedAmount < WS_BACKPRESSURE_HIGH_WATER_BYTES) {
      return;
    }
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 25);
      timer.unref();
    });
  }

  /**
   * Streams every missed delivery strictly after `since` using bounded internal
   * PostgreSQL cursor batches (`replayBatchSize`, default 500). Never silently
   * omits missed balls regardless of how far behind the client reconnected.
   */
  private async replayAndTransitionToLive(session: ClientSession, since: number): Promise<void> {
    let cursorSeq = since;

    while (session.ws.readyState === WebSocket.OPEN) {
      const batch = await this.prisma.ball.findMany({
        where: {
          matchId: session.matchId,
          seq: { gt: cursorSeq },
        },
        include: {
          aiCommentary: true,
        },
        orderBy: { seq: 'asc' },
        take: this.replayBatchSize,
      });

      if (session.ws.readyState !== WebSocket.OPEN) {
        this.removeSession(session);
        return;
      }

      if (batch.length === 0) {
        break;
      }

      for (const row of batch) {
        if (row.seq > session.lastSentSeq) {
          const event = serializeBallRecord(row, Date.now());
          this.safeSend(session.ws, JSON.stringify(event));
          session.lastSentSeq = event.seq;
        }
        cursorSeq = row.seq;
      }

      if (batch.length < this.replayBatchSize) {
        break;
      }

      await this.waitForSocketDrain(session.ws);
    }

    await this.drainBufferAndActivateLive(session);
  }

  private async drainBufferAndActivateLive(session: ClientSession): Promise<void> {
    // Cursor-batched gap closure: if any gap exists between `lastSentSeq` and the
    // earliest buffered live event, fetch complete batches from PostgreSQL until
    // no gap remains, then drain the buffer and flip to LIVE synchronously in one tick.
    while (session.ws.readyState === WebSocket.OPEN) {
      session.buffer.sort((a, b) => a.seq - b.seq);
      const firstUnseen = session.buffer.find((b) => b.seq > session.lastSentSeq);

      if (firstUnseen && firstUnseen.seq > session.lastSentSeq + 1) {
        const gapBatch = await this.prisma.ball.findMany({
          where: {
            matchId: session.matchId,
            seq: { gt: session.lastSentSeq, lt: firstUnseen.seq },
          },
          include: {
            aiCommentary: true,
          },
          orderBy: { seq: 'asc' },
          take: this.replayBatchSize,
        });

        if (session.ws.readyState !== WebSocket.OPEN) {
          this.removeSession(session);
          return;
        }

        if (gapBatch.length === 0) {
          // No more persisted rows in gap; proceed to synchronous final drain.
          break;
        }

        for (const row of gapBatch) {
          if (row.seq > session.lastSentSeq) {
            const event = serializeBallRecord(row, Date.now());
            this.safeSend(session.ws, JSON.stringify(event));
            session.lastSentSeq = event.seq;
          }
        }

        await this.waitForSocketDrain(session.ws);
        continue;
      }

      // Synchronous final drain + LIVE transition (atomic within a single JS tick).
      for (const buffered of session.buffer) {
        if (buffered.seq > session.lastSentSeq) {
          this.safeSend(session.ws, JSON.stringify(buffered));
          session.lastSentSeq = buffered.seq;
        }
      }
      session.buffer.length = 0;
      session.state = 'LIVE';
      return;
    }

    if (session.ws.readyState !== WebSocket.OPEN) {
      this.removeSession(session);
      return;
    }

    session.buffer.sort((a, b) => a.seq - b.seq);
    for (const buffered of session.buffer) {
      if (buffered.seq > session.lastSentSeq) {
        this.safeSend(session.ws, JSON.stringify(buffered));
        session.lastSentSeq = buffered.seq;
      }
    }
    session.buffer.length = 0;
    session.state = 'LIVE';
  }

  /**
   * Broadcasts a committed ball event to all subscribers of event.matchId.
   * Serializes the JSON payload once per broadcast for low-latency fan-out.
   */
  publishBall(event: BallEvent): void {
    const clients = this.rooms.get(event.matchId);
    if (!clients || clients.size === 0) {
      return;
    }

    const payload = JSON.stringify(event);

    for (const session of clients) {
      if (session.ws.readyState !== WebSocket.OPEN) {
        this.removeSession(session);
        continue;
      }

      if (session.state === 'REPLAYING') {
        session.buffer.push(event);
        continue;
      }

      // LIVE deduplication guard guarantees strictly increasing delivery seq.
      if (event.seq <= session.lastSentSeq) {
        continue;
      }

      this.safeSend(session.ws, payload);
      session.lastSentSeq = event.seq;
    }
  }

  /**
   * Broadcasts non-ball match sideband events (chat, prediction settlement,
   * leaderboard updates) to every open client subscribed to `matchId`.
   */
  publishMatchEvent(
    matchId: string,
    event:
      | WsCommentaryMessage
      | WsInningsSummaryMessage
      | WsPredictionSettledMessage
      | WsLeaderboardUpdateMessage
      | WsChatMessage,
  ): void {
    const clients = this.rooms.get(matchId);
    if (!clients || clients.size === 0) {
      return;
    }

    const payload = JSON.stringify(event);

    for (const session of clients) {
      if (session.ws.readyState !== WebSocket.OPEN) {
        this.removeSession(session);
        continue;
      }
      this.safeSend(session.ws, payload);
    }
  }

  private addSession(session: ClientSession): void {
    let room = this.rooms.get(session.matchId);
    if (!room) {
      room = new Set<ClientSession>();
      this.rooms.set(session.matchId, room);
    }
    room.add(session);
  }

  private removeSession(session: ClientSession): void {
    const room = this.rooms.get(session.matchId);
    if (!room) return;
    room.delete(session);
    if (room.size === 0) {
      this.rooms.delete(session.matchId);
    }
  }

  private safeSend(ws: WebSocket, payload: string): void {
    if (ws.readyState !== WebSocket.OPEN) {
      return;
    }
    try {
      ws.send(payload);
    } catch {
      // Socket closed mid-send; close listener will clean up.
    }
  }

  async close(): Promise<void> {
    clearInterval(this.heartbeatTimer);
    for (const clients of this.rooms.values()) {
      for (const session of clients) {
        try {
          session.ws.close(1001, 'Server shutting down');
        } catch {
          // Ignore close errors during shutdown.
        }
      }
    }
    this.rooms.clear();
    await new Promise<void>((resolve) => {
      this.wss.close(() => resolve());
    });
  }
}
