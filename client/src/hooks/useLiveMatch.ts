import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  BallEvent,
  ChatMessageRecord,
  InningsSummaryRecord,
  LeaderboardEntry,
  MatchSummary,
  PredictionRecord,
  ScoreboardState,
  WsPredictionSettledMessage,
  WsServerMessage,
} from '@shared/types';
import { loadOfflineSnapshot, saveOfflineSnapshot } from '../lib/offlineCache';

export type ConnectionStatus = 'connecting' | 'live' | 'reconnecting' | 'disconnected';

export interface UseLiveMatchOptions {
  matchId?: string;
  onChatMessage?: (message: ChatMessageRecord) => void;
  onPredictionSettled?: (event: WsPredictionSettledMessage) => void;
  onLeaderboardUpdate?: (entries: LeaderboardEntry[]) => void;
  onInningsSummary?: (summary: InningsSummaryRecord) => void;
}

export interface UseLiveMatchResult {
  match: MatchSummary | null;
  scoreboard: ScoreboardState | null;
  balls: BallEvent[];
  latestBall: BallEvent | null;
  lastSeq: number;
  status: ConnectionStatus;
  reconnectAttempt: number;
  isOffline: boolean;
  isShowingCachedData: boolean;
  cachedAt: string | null;
  error: string | null;
  reconnectNow: () => void;
}

const MAX_FEED_BALLS = 80;
const BASE_RECONNECT_MS = 1000;
const MAX_RECONNECT_MS = 10_000;

function mergeBallIntoFeed(prev: BallEvent[], incoming: BallEvent): BallEvent[] {
  const existingIdx = prev.findIndex((b) => b.seq === incoming.seq);
  if (existingIdx !== -1) {
    const existing = prev[existingIdx]!;
    if (!existing.aiCommentary && incoming.aiCommentary) {
      const next = [...prev];
      next[existingIdx] = { ...existing, aiCommentary: incoming.aiCommentary };
      return next;
    }
    return prev;
  }
  const merged = [incoming, ...prev];
  merged.sort((a, b) => b.seq - a.seq);
  return merged.slice(0, MAX_FEED_BALLS);
}

function buildWsUrl(matchId: string, since: number | null): string {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const params = new URLSearchParams({ matchId });
  if (since !== null && since >= 0) {
    params.set('since', String(since));
  }
  return `${protocol}//${window.location.host}/ws?${params.toString()}`;
}

export function useLiveMatch(options: UseLiveMatchOptions = {}): UseLiveMatchResult {
  const matchId = options.matchId ?? 'demo';

  const initialCache = loadOfflineSnapshot(matchId);

  const [match, setMatch] = useState<MatchSummary | null>(() => initialCache?.match ?? null);
  const [scoreboard, setScoreboard] = useState<ScoreboardState | null>(
    () => initialCache?.scoreboard ?? null,
  );
  const [balls, setBalls] = useState<BallEvent[]>(() => initialCache?.balls ?? []);
  const [latestBall, setLatestBall] = useState<BallEvent | null>(
    () => initialCache?.balls[0] ?? null,
  );
  const [lastSeq, setLastSeq] = useState<number>(() => initialCache?.lastSeq ?? 0);
  const [cachedAt, setCachedAt] = useState<string | null>(() => initialCache?.cachedAt ?? null);
  const [isOffline, setIsOffline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? !navigator.onLine : false,
  );
  const [status, setStatus] = useState<ConnectionStatus>(() =>
    typeof navigator !== 'undefined' && !navigator.onLine ? 'disconnected' : 'connecting',
  );
  const [reconnectAttempt, setReconnectAttempt] = useState<number>(0);
  const [error, setError] = useState<string | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  const lastSeqRef = useRef<number | null>(initialCache ? initialCache.lastSeq : null);
  const matchRef = useRef<MatchSummary | null>(initialCache?.match ?? null);
  const ballsRef = useRef<BallEvent[]>(initialCache?.balls ?? []);
  const attemptRef = useRef<number>(0);
  const unmountedRef = useRef<boolean>(false);

  const onChatRef = useRef(options.onChatMessage);
  const onSettledRef = useRef(options.onPredictionSettled);
  const onLeaderboardRef = useRef(options.onLeaderboardUpdate);
  const onSummaryRef = useRef(options.onInningsSummary);

  useEffect(() => {
    onChatRef.current = options.onChatMessage;
    onSettledRef.current = options.onPredictionSettled;
    onLeaderboardRef.current = options.onLeaderboardUpdate;
    onSummaryRef.current = options.onInningsSummary;
  }, [
    options.onChatMessage,
    options.onInningsSummary,
    options.onLeaderboardUpdate,
    options.onPredictionSettled,
  ]);

  const persistSnapshot = useCallback(
    (nextMatch: MatchSummary, nextScoreboard: ScoreboardState, nextBalls: BallEvent[], seq: number) => {
      const nowIso = new Date().toISOString();
      setCachedAt(nowIso);
      saveOfflineSnapshot({
        matchId,
        match: nextMatch,
        scoreboard: nextScoreboard,
        balls: nextBalls,
        lastSeq: seq,
        cachedAt: nowIso,
      });
    },
    [matchId],
  );

  const applyBallEvent = useCallback(
    (event: BallEvent) => {
      if (lastSeqRef.current !== null && event.seq <= lastSeqRef.current) {
        if (event.aiCommentary) {
          setBalls((prev) => {
            const updated = mergeBallIntoFeed(prev, event);
            ballsRef.current = updated;
            return updated;
          });
        }
        return;
      }

      lastSeqRef.current = event.seq;
      setLastSeq(event.seq);
      setScoreboard(event.scoreboard);
      setLatestBall(event);

      const nextBalls = mergeBallIntoFeed(ballsRef.current, event);
      ballsRef.current = nextBalls;
      setBalls(nextBalls);

      const prevMatch = matchRef.current;
      if (prevMatch) {
        const nextMatch: MatchSummary = {
          ...prevMatch,
          currentCycleNumber: event.cycleNumber,
          currentSeq: event.seq,
          scoreboard: event.scoreboard,
        };
        matchRef.current = nextMatch;
        setMatch(nextMatch);
        persistSnapshot(nextMatch, event.scoreboard, nextBalls, event.seq);
      }
    },
    [persistSnapshot],
  );

  const connect = useCallback(
    (isReconnect: boolean) => {
      if (unmountedRef.current) return;

      if (reconnectTimerRef.current !== null) {
        window.clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }

      if (wsRef.current) {
        wsRef.current.onopen = null;
        wsRef.current.onmessage = null;
        wsRef.current.onclose = null;
        wsRef.current.onerror = null;
        if (
          wsRef.current.readyState === WebSocket.OPEN ||
          wsRef.current.readyState === WebSocket.CONNECTING
        ) {
          wsRef.current.close();
        }
        wsRef.current = null;
      }

      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        setIsOffline(true);
        setStatus('disconnected');
        return;
      }

      setStatus(isReconnect ? 'reconnecting' : 'connecting');

      const sinceParam = lastSeqRef.current;
      const ws = new WebSocket(buildWsUrl(matchId, sinceParam));
      wsRef.current = ws;

      ws.onopen = () => {
        if (unmountedRef.current || wsRef.current !== ws) return;
        attemptRef.current = 0;
        setReconnectAttempt(0);
        setIsOffline(false);
        setStatus('live');
        setError(null);
      };

      ws.onmessage = (evt) => {
        if (unmountedRef.current || wsRef.current !== ws) return;
        let msg: WsServerMessage;
        try {
          msg = JSON.parse(String(evt.data)) as WsServerMessage;
        } catch {
          return;
        }

        if (msg.type === 'ball') {
          applyBallEvent(msg);
          return;
        }

        if (msg.type === 'commentary') {
          setBalls((prev) => {
            const updated = prev.map((b) =>
              b.seq === msg.seq ? { ...b, aiCommentary: msg.commentary } : b,
            );
            ballsRef.current = updated;
            return updated;
          });
          setLatestBall((prev) =>
            prev && prev.seq === msg.seq ? { ...prev, aiCommentary: msg.commentary } : prev,
          );
          return;
        }

        if (msg.type === 'innings_summary') {
          onSummaryRef.current?.(msg.summary);
          return;
        }

        if (msg.type === 'snapshot') {
          matchRef.current = msg.match;
          setMatch(msg.match);
          setScoreboard(msg.match.scoreboard);
          const sortedDesc = [...msg.match.recentBalls].sort((a, b) => b.seq - a.seq);
          const trimmed = sortedDesc.slice(0, MAX_FEED_BALLS);
          ballsRef.current = trimmed;
          setBalls(trimmed);
          if (trimmed[0]) {
            setLatestBall(trimmed[0]);
          }
          const nextSeq =
            lastSeqRef.current === null || msg.currentSeq > lastSeqRef.current
              ? msg.currentSeq
              : lastSeqRef.current;
          lastSeqRef.current = nextSeq;
          setLastSeq(nextSeq);
          persistSnapshot(msg.match, msg.match.scoreboard, trimmed, nextSeq);
          return;
        }

        if (msg.type === 'chat') {
          onChatRef.current?.(msg.message);
          return;
        }

        if (msg.type === 'prediction_settled') {
          onSettledRef.current?.(msg);
          return;
        }

        if (msg.type === 'leaderboard_update') {
          onLeaderboardRef.current?.(msg.leaderboard);
          return;
        }

        if (msg.type === 'error') {
          setError(msg.message);
        }
      };

      ws.onerror = () => {
        if (unmountedRef.current || wsRef.current !== ws) return;
        if (typeof navigator !== 'undefined' && !navigator.onLine) {
          setIsOffline(true);
          setStatus('disconnected');
        } else {
          setError('Live stream interrupted. Reconnecting automatically...');
        }
      };

      ws.onclose = () => {
        if (unmountedRef.current || wsRef.current !== ws) return;
        wsRef.current = null;

        if (typeof navigator !== 'undefined' && !navigator.onLine) {
          setIsOffline(true);
          setStatus('disconnected');
          return;
        }

        attemptRef.current += 1;
        setReconnectAttempt(attemptRef.current);
        setStatus('reconnecting');

        const backoffMs = Math.min(
          MAX_RECONNECT_MS,
          BASE_RECONNECT_MS * Math.pow(2, Math.min(attemptRef.current - 1, 4)),
        );
        reconnectTimerRef.current = window.setTimeout(() => {
          connect(true);
        }, backoffMs);
      };
    },
    [applyBallEvent, matchId, persistSnapshot],
  );

  const reconnectNow = useCallback(() => {
    attemptRef.current = 0;
    setReconnectAttempt(0);
    connect(true);
  }, [connect]);

  // React immediately to browser offline / online transitions for seamless PWA recovery
  useEffect(() => {
    const handleOffline = () => {
      setIsOffline(true);
      setStatus('disconnected');
      if (reconnectTimerRef.current !== null) {
        window.clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
    };

    const handleOnline = () => {
      setIsOffline(false);
      setError(null);
      attemptRef.current = 0;
      setReconnectAttempt(0);
      connect(true);
    };

    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);
    return () => {
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
    };
  }, [connect]);

  useEffect(() => {
    unmountedRef.current = false;

    let cancelled = false;
    async function bootstrap(): Promise<void> {
      try {
        const res = await fetch(`/api/matches/${encodeURIComponent(matchId)}`);
        if (!res.ok) {
          throw new Error(`Failed to load match (${res.status})`);
        }
        const data = (await res.json()) as { match: MatchSummary };
        if (cancelled) return;

        // If we had an older cached seq, reconcile any missed balls via WS `since=<lastSeq>`
        // once connected; only advance local match snapshot if server seq >= cached seq.
        const prevSeq = lastSeqRef.current;
        matchRef.current = data.match;
        setMatch(data.match);
        setScoreboard(data.match.scoreboard);

        const sortedDesc = [...data.match.recentBalls].sort((a, b) => b.seq - a.seq);
        const mergedBalls = sortedDesc.slice(0, MAX_FEED_BALLS);
        ballsRef.current = mergedBalls;
        setBalls(mergedBalls);
        if (mergedBalls[0]) {
          setLatestBall(mergedBalls[0]);
        }

        const effectiveSeq =
          prevSeq !== null && prevSeq < data.match.currentSeq && prevSeq > 0
            ? data.match.currentSeq
            : data.match.currentSeq;
        lastSeqRef.current = effectiveSeq;
        setLastSeq(effectiveSeq);
        setError(null);
        persistSnapshot(data.match, data.match.scoreboard, mergedBalls, effectiveSeq);
      } catch (err) {
        if (cancelled) return;
        if (!matchRef.current) {
          setError(err instanceof Error ? err.message : 'Unable to reach Krikbuzz Live server');
        }
      } finally {
        if (!cancelled) {
          connect(false);
        }
      }
    }

    void bootstrap();

    return () => {
      cancelled = true;
      unmountedRef.current = true;
      if (reconnectTimerRef.current !== null) {
        window.clearTimeout(reconnectTimerRef.current);
      }
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, [connect, matchId, persistSnapshot]);

  const isShowingCachedData = Boolean(
    cachedAt && (isOffline || status === 'disconnected' || status === 'reconnecting'),
  );

  return {
    match,
    scoreboard,
    balls,
    latestBall,
    lastSeq,
    status,
    reconnectAttempt,
    isOffline,
    isShowingCachedData,
    cachedAt,
    error,
    reconnectNow,
  };
}

export function mergePredictionsList(
  prev: PredictionRecord[],
  updates: PredictionRecord[],
): PredictionRecord[] {
  const byId = new Map<string, PredictionRecord>();
  for (const item of prev) {
    byId.set(item.id, item);
  }
  for (const item of updates) {
    byId.set(item.id, item);
  }
  return Array.from(byId.values())
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
    .slice(0, 40);
}
