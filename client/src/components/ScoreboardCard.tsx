import { Flame, Shield, Target, Trophy } from 'lucide-react';
import type { BallEvent, MatchSummary, ScoreboardState } from '@shared/types';

interface ScoreboardCardProps {
  match: MatchSummary;
  scoreboard: ScoreboardState;
  latestBall: BallEvent | null;
}

function getFlashBadge(ball: BallEvent | null): {
  text: string;
  tone: string;
  cardRing: string;
} | null {
  if (!ball) return null;
  if (ball.isWicket) {
    return {
      text: `WICKET · ${ball.wicketType ?? 'OUT'}`,
      tone: 'bg-rose-500/20 text-rose-200 ring-rose-500/50',
      cardRing: 'border-rose-500/45 animate-wicket-glow',
    };
  }
  if (ball.outcome === 'SIX') {
    return {
      text: 'MAXIMUM SIX!',
      tone: 'bg-amber-500/20 text-amber-200 ring-amber-400/50',
      cardRing: 'border-amber-400/40',
    };
  }
  if (ball.outcome === 'FOUR') {
    return {
      text: 'BOUNDARY FOUR!',
      tone: 'bg-emerald-500/20 text-emerald-200 ring-emerald-400/50',
      cardRing: 'border-emerald-400/40',
    };
  }
  if (ball.outcome === 'NO_BALL') {
    return {
      text: `NO BALL (${ball.label})`,
      tone: 'bg-orange-500/20 text-orange-200 ring-orange-400/40',
      cardRing: 'border-slate-800/90',
    };
  }
  if (ball.outcome === 'WIDE') {
    return {
      text: 'WIDE BALL',
      tone: 'bg-sky-500/20 text-sky-200 ring-sky-400/40',
      cardRing: 'border-slate-800/90',
    };
  }
  return null;
}

export function ScoreboardCard({ match, scoreboard, latestBall }: ScoreboardCardProps) {
  const flash = getFlashBadge(latestBall);
  const inningsLabel = scoreboard.innings === 1 ? '1ST INNINGS' : '2ND INNINGS · CHASE';

  const maxLegalBalls = Math.max(1, scoreboard.maxOvers * 6);
  const oversProgressPct = Math.min(100, Math.round((scoreboard.legalBalls / maxLegalBalls) * 100));
  const chaseProgressPct =
    scoreboard.target && scoreboard.target > 0
      ? Math.min(100, Math.round((scoreboard.runs / scoreboard.target) * 100))
      : null;

  return (
    <section
      aria-label="Live match scoreboard"
      className={`overflow-hidden rounded-2xl border bg-gradient-to-b from-[#111d36] via-[#0e182e] to-[#0a1222] shadow-2xl shadow-black/45 transition-colors duration-300 ${
        flash?.cardRing ?? 'border-slate-800/90'
      }`}
    >
      {/* Top Broadcast Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 bg-[#0b1326]/95 px-3.5 py-2.5 sm:px-6">
        <div className="flex items-center gap-2 text-xs font-semibold tracking-wide text-slate-300">
          <span className="rounded bg-emerald-500/15 px-2 py-0.5 font-mono text-[11px] font-bold text-emerald-300 ring-1 ring-emerald-500/30">
            {inningsLabel}
          </span>
          <span className="text-slate-400">
            {match.teamAShort} vs {match.teamBShort}
          </span>
        </div>

        {flash && (
          <div
            key={latestBall?.seq}
            role="status"
            aria-live="polite"
            className={`animate-ball-pop inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-bold tracking-wide ring-1 ${flash.tone}`}
          >
            <Flame className="h-3 w-3" />
            {flash.text}
          </div>
        )}
      </div>

      {/* Main Scoreboard Body */}
      <div className="px-3.5 py-4 sm:px-6 sm:py-6">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between sm:gap-5">
          {/* Batting Team + Giant Score */}
          <div className="space-y-2">
            <div className="flex items-center gap-2.5">
              <span className="inline-flex h-8 min-w-12 items-center justify-center rounded-lg bg-emerald-500/15 px-2 font-mono text-xs font-bold tracking-wider text-emerald-300 ring-1 ring-emerald-500/30">
                {scoreboard.battingTeamShort}
              </span>
              <div>
                <p className="text-sm font-bold text-white sm:text-base">
                  {scoreboard.battingTeam}
                </p>
                <p className="text-xs text-slate-400">
                  vs {scoreboard.bowlingTeam} ({scoreboard.bowlingTeamShort})
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 pt-1" aria-live="polite">
              <span
                key={`${scoreboard.runs}-${scoreboard.wickets}`}
                className="animate-score-pulse font-mono text-4xl font-extrabold tracking-tight text-white tabular-nums sm:text-6xl"
              >
                {scoreboard.runs}/{scoreboard.wickets}
              </span>
              <span className="font-mono text-base font-semibold text-emerald-400 tabular-nums sm:text-xl">
                ({scoreboard.overs} / {scoreboard.maxOvers} ov)
              </span>
            </div>
          </div>

          {/* Key Rate Metrics */}
          <div className="grid grid-cols-3 gap-1.5 sm:min-w-[290px] sm:gap-2.5">
            <div className="min-w-0 rounded-xl border border-slate-800 bg-[#070e1d]/90 px-2 py-2 sm:px-3 sm:py-2.5">
              <p className="truncate text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                Run Rate
              </p>
              <p className="mt-0.5 font-mono text-base font-bold text-emerald-400 tabular-nums sm:text-lg">
                {scoreboard.runRate.toFixed(2)}
              </p>
            </div>
            <div className="min-w-0 rounded-xl border border-slate-800 bg-[#070e1d]/90 px-2 py-2 sm:px-3 sm:py-2.5">
              <p className="truncate text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                4s / 6s
              </p>
              <p className="mt-0.5 font-mono text-base font-bold text-slate-100 tabular-nums sm:text-lg">
                {scoreboard.fours}
                <span className="text-slate-500">/</span>
                {scoreboard.sixes}
              </p>
            </div>
            <div className="min-w-0 rounded-xl border border-slate-800 bg-[#070e1d]/90 px-2 py-2 sm:px-3 sm:py-2.5">
              <p className="truncate text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                Extras
              </p>
              <p className="mt-0.5 font-mono text-base font-bold text-slate-100 tabular-nums sm:text-lg">
                {scoreboard.extras}
              </p>
            </div>
          </div>
        </div>

        {/* Real Overs Completion Bar */}
        <div className="mt-4 space-y-1">
          <div className="flex items-center justify-between font-mono text-[10px] text-slate-400 tabular-nums">
            <span>Innings Progress · {scoreboard.legalBalls} / {maxLegalBalls} legal balls</span>
            <span>{oversProgressPct}%</span>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800/90">
            <div
              className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-teal-300 transition-all duration-300"
              style={{ width: `${oversProgressPct}%` }}
            />
          </div>
        </div>

        {/* 2nd Innings Target & Chase Equation */}
        {scoreboard.target !== null && (
          <div className="mt-3.5 space-y-2 rounded-xl border border-emerald-500/25 bg-emerald-500/8 px-3.5 py-2.5 text-xs sm:text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-medium text-emerald-200">
                <Target className="h-4 w-4 shrink-0 text-emerald-400" />
                {scoreboard.matchStatus === 'MATCH_COMPLETE' && scoreboard.resultText ? (
                  <span className="font-semibold text-white">{scoreboard.resultText}</span>
                ) : (
                  <span>
                    <strong className="text-white">{scoreboard.battingTeamShort}</strong> need{' '}
                    <strong className="font-mono text-emerald-300 tabular-nums">
                      {scoreboard.requiredRuns ?? 0}
                    </strong>{' '}
                    runs from{' '}
                    <strong className="font-mono text-white tabular-nums">
                      {scoreboard.remainingBalls}
                    </strong>{' '}
                    balls
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-xs text-slate-300 tabular-nums">
                {scoreboard.firstInningsScore && (
                  <span>
                    {scoreboard.firstInningsScore.teamShort}:{' '}
                    <strong className="text-white">
                      {scoreboard.firstInningsScore.runs}/{scoreboard.firstInningsScore.wickets}
                    </strong>
                  </span>
                )}
                <span>
                  Target: <strong className="text-white">{scoreboard.target}</strong>
                </span>
                {scoreboard.requiredRunRate !== null && scoreboard.matchStatus === 'LIVE' && (
                  <span>
                    RRR:{' '}
                    <strong className="text-amber-300">
                      {scoreboard.requiredRunRate.toFixed(2)}
                    </strong>
                  </span>
                )}
              </div>
            </div>
            {chaseProgressPct !== null && (
              <div className="h-1 w-full overflow-hidden rounded-full bg-slate-900/90">
                <div
                  className="h-full rounded-full bg-amber-400 transition-all duration-300"
                  style={{ width: `${chaseProgressPct}%` }}
                />
              </div>
            )}
          </div>
        )}

        {/* Innings Break / Match Complete Result Banner */}
        {scoreboard.resultText && scoreboard.target === null && (
          <div className="mt-4 flex items-center gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs font-semibold text-amber-200 sm:text-sm">
            <Trophy className="h-4 w-4 shrink-0 text-amber-400" />
            <span>{scoreboard.resultText}</span>
          </div>
        )}

        {/* Active Players: Striker, Non-Striker & Bowler */}
        <div className="mt-4 grid grid-cols-1 gap-2.5 border-t border-slate-800/80 pt-4 sm:grid-cols-3">
          {/* Striker */}
          <div className="rounded-xl border border-emerald-500/30 bg-[#081022] p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="flex min-w-0 items-center gap-1.5 text-xs font-bold text-white">
                <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-400" />
                <span className="truncate">{scoreboard.striker.name}*</span>
              </span>
              <span className="shrink-0 font-mono text-[11px] text-emerald-400 tabular-nums">
                SR {scoreboard.striker.strikeRate.toFixed(1)}
              </span>
            </div>
            <div className="mt-1.5 flex items-baseline justify-between font-mono tabular-nums">
              <span className="text-lg font-bold text-white">
                {scoreboard.striker.runs}
                <span className="ml-1 text-xs font-normal text-slate-400">
                  ({scoreboard.striker.balls})
                </span>
              </span>
              <span className="text-[11px] text-slate-400">
                4s:{scoreboard.striker.fours} · 6s:{scoreboard.striker.sixes}
              </span>
            </div>
          </div>

          {/* Non-Striker */}
          <div className="rounded-xl border border-slate-800/90 bg-[#081022] p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="truncate text-xs font-semibold text-slate-200">
                {scoreboard.nonStriker.name}
              </span>
              <span className="shrink-0 font-mono text-[11px] text-slate-400 tabular-nums">
                SR {scoreboard.nonStriker.strikeRate.toFixed(1)}
              </span>
            </div>
            <div className="mt-1.5 flex items-baseline justify-between font-mono tabular-nums">
              <span className="text-lg font-bold text-slate-200">
                {scoreboard.nonStriker.runs}
                <span className="ml-1 text-xs font-normal text-slate-400">
                  ({scoreboard.nonStriker.balls})
                </span>
              </span>
              <span className="text-[11px] text-slate-500">
                4s:{scoreboard.nonStriker.fours} · 6s:{scoreboard.nonStriker.sixes}
              </span>
            </div>
          </div>

          {/* Current Bowler */}
          <div className="rounded-xl border border-slate-800/90 bg-[#081022] p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="flex min-w-0 items-center gap-1.5 text-xs font-semibold text-sky-300">
                <Shield className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{scoreboard.bowler.name}</span>
              </span>
              <span className="shrink-0 font-mono text-[11px] text-slate-400 tabular-nums">
                ECON {scoreboard.bowler.economy.toFixed(2)}
              </span>
            </div>
            <div className="mt-1.5 flex items-baseline justify-between font-mono tabular-nums">
              <span className="text-lg font-bold text-white">
                {scoreboard.bowler.wickets}-{scoreboard.bowler.runsConceded}
              </span>
              <span className="text-xs text-slate-400">{scoreboard.bowler.overs} ov</span>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
