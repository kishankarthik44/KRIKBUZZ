import { Activity, Database, Sparkles } from 'lucide-react';
import type { BallEvent, DeliveryOutcome } from '@shared/types';

interface BallFeedProps {
  balls: BallEvent[];
}

function getBadgeClasses(outcome: DeliveryOutcome, isWicket: boolean): string {
  if (isWicket) {
    return 'bg-rose-500 text-white shadow-sm shadow-rose-500/30';
  }
  switch (outcome) {
    case 'SIX':
      return 'bg-amber-400 text-slate-950 shadow-sm shadow-amber-400/30';
    case 'FOUR':
      return 'bg-emerald-400 text-slate-950 shadow-sm shadow-emerald-400/30';
    case 'WIDE':
      return 'bg-sky-500/25 text-sky-200 ring-1 ring-sky-400/40';
    case 'NO_BALL':
      return 'bg-orange-500/25 text-orange-200 ring-1 ring-orange-400/40';
    case 'DOT':
      return 'bg-slate-800 text-slate-400 ring-1 ring-slate-700';
    default:
      return 'bg-slate-700/80 text-white ring-1 ring-slate-600';
  }
}

function formatTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function BallFeed({ balls }: BallFeedProps) {
  return (
    <section className="min-w-0 overflow-hidden rounded-2xl border border-slate-800/90 bg-[#0d1629]/90">
      <div className="flex items-center justify-between border-b border-slate-800/80 px-3.5 py-3 sm:px-5">
        <div className="flex items-center gap-2">
          <Activity className="h-4 w-4 text-emerald-400" />
          <h2 className="text-sm font-bold tracking-wide text-white">Ball-by-Ball Live Feed</h2>
        </div>
        <span className="font-mono text-xs text-slate-400 tabular-nums">
          {balls.length} {balls.length === 1 ? 'delivery' : 'deliveries'}
        </span>
      </div>

      {balls.length === 0 ? (
        <div className="px-4 py-10 text-center text-sm text-slate-400">
          Live match engine is running. The next delivery will appear here automatically.
        </div>
      ) : (
        <ul className="divide-y divide-slate-800/70">
          {balls.map((ball, index) => {
            const ai = ball.aiCommentary;
            const displayLine = ai?.content ?? ball.commentary;

            return (
              <li
                key={ball.seq}
                className={`px-3.5 py-3.5 transition-colors hover:bg-slate-800/30 sm:px-5 ${
                  index === 0 ? 'animate-ball-pop bg-emerald-500/[0.04]' : ''
                }`}
              >
                <div className="flex items-start gap-2.5 sm:gap-4">
                  {/* Over + Outcome Badge */}
                  <div className="flex shrink-0 flex-col items-center gap-1.5 pt-0.5">
                    <span
                      className={`flex h-8 min-w-8 items-center justify-center rounded-xl px-1.5 font-mono text-xs font-extrabold sm:h-9 sm:min-w-9 sm:px-2 ${getBadgeClasses(
                        ball.outcome,
                        ball.isWicket,
                      )}`}
                    >
                      {ball.label}
                    </span>
                    <span className="font-mono text-[11px] font-semibold text-slate-400 tabular-nums">
                      {ball.over}
                    </span>
                  </div>

                  {/* Commentary + Metadata */}
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                      <div className="flex flex-wrap items-center gap-1.5 text-xs font-semibold text-slate-200">
                        <span>{ball.bowler}</span>
                        <span className="text-slate-500">to</span>
                        <span className="text-emerald-300">{ball.batsman}</span>
                        {!ball.isLegal && (
                          <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-bold uppercase text-amber-300 ring-1 ring-amber-500/30">
                            Extra Ball
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5 font-mono text-[11px] text-slate-400 tabular-nums">
                        <span className="font-semibold text-slate-200">
                          {ball.scoreboard.battingTeamShort} {ball.scoreboard.runs}/
                          {ball.scoreboard.wickets}
                        </span>
                        <span className="text-slate-600">·</span>
                        <span>#{ball.seq}</span>
                        <span className="hidden text-slate-600 sm:inline">·</span>
                        <span className="hidden sm:inline">{formatTime(ball.timestamp)}</span>
                      </div>
                    </div>

                    <p className="mt-1 break-words text-sm leading-relaxed text-slate-200">
                      {displayLine}
                    </p>

                    {/* AI Commentary Source / Fallback Status Indicator */}
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                      {ai && !ai.isFallback && ai.status === 'COMPLETED' ? (
                        <span className="inline-flex items-center gap-1 rounded bg-emerald-500/12 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-emerald-300 ring-1 ring-emerald-500/25">
                          <Sparkles className="h-2.5 w-2.5" />
                          AI Commentary{ai.cacheHit ? ' · cached' : ''}
                        </span>
                      ) : ai && ai.isFallback ? (
                        <span
                          title={ai.errorReason ?? 'Deterministic commentary fallback'}
                          className="inline-flex items-center gap-1 rounded bg-slate-800/90 px-1.5 py-0.5 font-mono text-[10px] text-slate-400 ring-1 ring-slate-700/80"
                        >
                          <Database className="h-2.5 w-2.5 text-amber-400/80" />
                          Deterministic Fallback
                        </span>
                      ) : (
                        <span className="font-mono text-[10px] text-slate-500">
                          Live delivery · syncing commentary...
                        </span>
                      )}
                    </div>

                    {ball.scoreboard.matchStatus !== 'LIVE' && ball.scoreboard.resultText && (
                      <div className="mt-2 inline-flex items-center rounded-lg bg-emerald-500/12 px-2.5 py-1 text-xs font-semibold text-emerald-300 ring-1 ring-emerald-500/30">
                        {ball.scoreboard.resultText}
                      </div>
                    )}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
