import type { BallEvent, MatchSummary, ScoreboardState } from '@shared/types';

export interface CachedScorecardSnapshot {
  matchId: string;
  match: MatchSummary;
  scoreboard: ScoreboardState;
  balls: BallEvent[];
  lastSeq: number;
  cachedAt: string;
}

const STORAGE_PREFIX = 'krikbuzz_offline_snapshot_v1_';

export function getOfflineSnapshotKey(matchId: string): string {
  return `${STORAGE_PREFIX}${matchId}`;
}

export function saveOfflineSnapshot(
  snapshot: CachedScorecardSnapshot,
  storage: Pick<Storage, 'setItem'> | null = typeof window !== 'undefined' ? window.localStorage : null,
): void {
  if (!storage) return;
  try {
    const trimmed: CachedScorecardSnapshot = {
      ...snapshot,
      balls: snapshot.balls.slice(0, 40),
    };
    storage.setItem(getOfflineSnapshotKey(snapshot.matchId), JSON.stringify(trimmed));
  } catch {
    // Ignore private-mode or quota errors cleanly.
  }
}

export function loadOfflineSnapshot(
  matchId: string,
  storage: Pick<Storage, 'getItem'> | null = typeof window !== 'undefined' ? window.localStorage : null,
): CachedScorecardSnapshot | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(getOfflineSnapshotKey(matchId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedScorecardSnapshot>;
    if (
      !parsed ||
      typeof parsed.cachedAt !== 'string' ||
      typeof parsed.lastSeq !== 'number' ||
      !parsed.match ||
      !parsed.scoreboard ||
      !Array.isArray(parsed.balls)
    ) {
      return null;
    }
    return parsed as CachedScorecardSnapshot;
  } catch {
    return null;
  }
}

export function formatCachedTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}
