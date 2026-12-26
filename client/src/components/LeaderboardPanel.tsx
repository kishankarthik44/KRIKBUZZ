import { Award, Loader2, Trophy } from 'lucide-react';
import type { LeaderboardEntry } from '@shared/types';

interface LeaderboardPanelProps {
  entries: LeaderboardEntry[];
  loading: boolean;
  error: string | null;
  currentUserId: string | null;
}

function rankBadgeClasses(rank: number): string {
  if (rank === 1) return 'bg-amber-400 text-slate-950 shadow-sm shadow-amber-400/30';
  if (rank === 2) return 'bg-slate-200 text-slate-950';
  if (rank === 3) return 'bg-amber-700/85 text-amber-100';
  return 'bg-slate-800 text-slate-300';
}

export function LeaderboardPanel({
  entries,
  loading,
  error,
  currentUserId,
}: LeaderboardPanelProps) {
  return (
    <section
      aria-labelledby="leaderboard-heading"
      className="min-w-0 overflow-hidden rounded-2xl border border-slate-800/90 bg-[#0d1629]/95 shadow-xl shadow-black/30"
    >
      <div className="flex items-center justify-between gap-2 border-b border-slate-800/80 bg-[#0a1222] px-4 py-3">
        <div className="flex items-center gap-2">
          <Trophy className="h-4 w-4 text-amber-400" />
          <h2 id="leaderboard-heading" className="text-sm font-bold tracking-wide text-white">
            Live Leaderboard
          </h2>
        </div>
        <span className="rounded bg-slate-800/90 px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-slate-400">
          All Cycles
        </span>
      </div>

      <div className="p-3">
        {loading ? (
          <div className="flex items-center justify-center gap-2 py-8 text-xs text-slate-400">
            <Loader2 className="h-4 w-4 animate-spin text-emerald-400" />
            <span>Loading leaderboard...</span>
          </div>
        ) : error ? (
          <p className="py-6 text-center text-xs text-rose-300">{error}</p>
        ) : entries.length === 0 ? (
          <div className="flex flex-col items-center gap-1.5 py-7 text-center">
            <Award className="h-6 w-6 text-slate-600" />
            <p className="text-xs font-medium text-slate-300">No ranked fans yet</p>
            <p className="text-[11px] text-slate-500">
              Rankings update live as soon as predicted overs complete.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-800/80 text-[10px] uppercase tracking-wider text-slate-500">
                  <th className="py-2 pr-2 font-semibold">#</th>
                  <th className="py-2 pr-2 font-semibold">Fan</th>
                  <th className="py-2 px-1.5 text-right font-semibold">Pts</th>
                  <th className="py-2 px-1.5 text-right font-semibold">Exact</th>
                  <th className="py-2 pl-1.5 text-right font-semibold">Acc</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60 font-mono tabular-nums">
                {entries.slice(0, 10).map((entry) => {
                  const isMe = currentUserId === entry.userId;
                  return (
                    <tr
                      key={entry.userId}
                      className={isMe ? 'bg-emerald-500/10' : 'hover:bg-slate-800/25'}
                    >
                      <td className="py-2.5 pr-2">
                        <span
                          className={`inline-flex h-5 w-5 items-center justify-center rounded-md text-[10px] font-extrabold ${rankBadgeClasses(
                            entry.rank,
                          )}`}
                        >
                          {entry.rank}
                        </span>
                      </td>
                      <td className="max-w-[125px] truncate py-2.5 pr-2 font-sans font-semibold text-slate-200">
                        {entry.name}
                        {isMe && (
                          <span className="ml-1.5 rounded bg-emerald-500/20 px-1 py-0.5 font-mono text-[9px] font-bold text-emerald-300">
                            YOU
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-1.5 text-right font-bold text-emerald-400">
                        {entry.totalPoints}
                      </td>
                      <td className="py-2.5 px-1.5 text-right text-slate-300">
                        {entry.correctPredictions}/{entry.predictionCount}
                      </td>
                      <td className="py-2.5 pl-1.5 text-right text-slate-400">
                        <div className="flex flex-col items-end gap-0.5">
                          <span>{entry.accuracy.toFixed(0)}%</span>
                          <span className="block h-1 w-10 overflow-hidden rounded-full bg-slate-800">
                            <span
                              className="block h-full rounded-full bg-emerald-400"
                              style={{ width: `${Math.min(100, Math.max(0, entry.accuracy))}%` }}
                            />
                          </span>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}
