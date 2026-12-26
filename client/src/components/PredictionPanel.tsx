import { useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Loader2,
  Lock,
  Sparkles,
  Target,
} from 'lucide-react';
import type {
  AuthUser,
  BallEvent,
  PredictionBucket,
  PredictionRecord,
  ScoreboardState,
} from '@shared/types';

interface PredictionPanelProps {
  matchId: string;
  scoreboard: ScoreboardState;
  balls: BallEvent[];
  user: AuthUser | null;
  token: string | null;
  predictions: PredictionRecord[];
  loadingPredictions: boolean;
  onPredictionCreated: (prediction: PredictionRecord) => void;
  onOpenAuth: (mode: 'login' | 'signup') => void;
}

const BUCKET_OPTIONS: ReadonlyArray<{
  value: PredictionBucket;
  title: string;
  subtitle: string;
}> = [
  { value: '0-5', title: '0–5 Runs', subtitle: 'Tight over' },
  { value: '6-10', title: '6–10 Runs', subtitle: 'Balanced' },
  { value: '11+', title: '11+ Runs', subtitle: 'Big over' },
];

function getStatusPill(pred: PredictionRecord): { label: string; classes: string } {
  switch (pred.status) {
    case 'WON':
      return {
        label: `+${pred.pointsAwarded} pts · Exact`,
        classes: 'bg-emerald-500/20 text-emerald-300 ring-emerald-500/40',
      };
    case 'PARTIAL':
      return {
        label: `+${pred.pointsAwarded} pts · Adjacent`,
        classes: 'bg-sky-500/20 text-sky-300 ring-sky-500/40',
      };
    case 'LOST':
      return {
        label: '0 pts · Missed',
        classes: 'bg-slate-800 text-slate-400 ring-slate-700',
      };
    case 'VOID':
      return {
        label: 'Void · Incomplete',
        classes: 'bg-slate-800/70 text-slate-500 ring-slate-700/70',
      };
    default:
      return {
        label: 'Locked · Pending',
        classes: 'bg-amber-500/15 text-amber-300 ring-amber-500/35',
      };
  }
}

export function PredictionPanel({
  matchId,
  scoreboard,
  balls,
  user,
  token,
  predictions,
  loadingPredictions,
  onPredictionCreated,
  onOpenAuth,
}: PredictionPanelProps) {
  const [selectedBucket, setSelectedBucket] = useState<PredictionBucket | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'error' | 'success'; text: string } | null>(null);

  // Determine the next predictable 1-indexed over (1..maxOvers).
  // An over is locked the moment its first ball (legal OR illegal wide/no-ball) is bowled.
  const targetState = useMemo(() => {
    const currentOverIndex = Math.floor(scoreboard.legalBalls / 6);
    const currentOverStarted =
      scoreboard.legalBalls % 6 > 0 ||
      balls.some(
        (b) =>
          b.cycleNumber === scoreboard.cycleNumber &&
          b.innings === scoreboard.innings &&
          b.overNumber === currentOverIndex,
      );

    const currentOver1Indexed = currentOverIndex + 1;

    if (scoreboard.matchStatus !== 'LIVE') {
      return {
        canPredict: false,
        targetOver: null as number | null,
        ballsUntilLock: 0,
        reason:
          scoreboard.matchStatus === 'INNINGS_COMPLETE'
            ? 'Innings break — predictions reopen on the first ball of Innings 2.'
            : 'Match complete — next match cycle starting shortly.',
      };
    }

    const nextOpenOver = currentOverStarted ? currentOver1Indexed + 1 : currentOver1Indexed;
    if (nextOpenOver > scoreboard.maxOvers) {
      return {
        canPredict: false,
        targetOver: null as number | null,
        ballsUntilLock: 0,
        reason: `Final over (Over ${scoreboard.maxOvers}) is underway. Next prediction opens in the next innings.`,
      };
    }

    const ballsLeftInCurrentOver = currentOverStarted ? 6 - (scoreboard.legalBalls % 6) : 0;

    return {
      canPredict: true,
      targetOver: nextOpenOver,
      ballsUntilLock: ballsLeftInCurrentOver,
      reason: null,
    };
  }, [balls, scoreboard]);

  const existingForTarget = useMemo(() => {
    if (!targetState.targetOver) return null;
    return (
      predictions.find(
        (p) =>
          p.cycleNumber === scoreboard.cycleNumber &&
          p.innings === scoreboard.innings &&
          p.over === targetState.targetOver,
      ) ?? null
    );
  }, [predictions, scoreboard.cycleNumber, scoreboard.innings, targetState.targetOver]);

  async function handleSubmit(): Promise<void> {
    if (!user || !token) {
      onOpenAuth('login');
      return;
    }
    if (!targetState.targetOver || !selectedBucket) {
      return;
    }

    setSubmitting(true);
    setFeedback(null);

    try {
      const res = await fetch(`/api/matches/${encodeURIComponent(matchId)}/predictions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          innings: scoreboard.innings,
          over: targetState.targetOver,
          bucket: selectedBucket,
        }),
      });

      const body = (await res.json().catch(() => ({}))) as {
        prediction?: PredictionRecord;
        message?: string;
      };

      if (!res.ok || !body.prediction) {
        setFeedback({
          type: 'error',
          text: body.message ?? 'Could not lock prediction. The over may have just started.',
        });
        return;
      }

      onPredictionCreated(body.prediction);
      setSelectedBucket(null);
      setFeedback({
        type: 'success',
        text: `Locked "${body.prediction.bucket}" for Innings ${body.prediction.innings}, Over ${body.prediction.over}!`,
      });
    } catch {
      setFeedback({
        type: 'error',
        text: 'Network error while submitting prediction. Please retry.',
      });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section
      aria-labelledby="prediction-heading"
      className="overflow-hidden rounded-2xl border border-slate-800/90 bg-[#0d1629]/95 shadow-xl shadow-black/30"
    >
      <div className="flex items-center justify-between gap-2 border-b border-slate-800/80 bg-[#0a1222] px-4 py-3">
        <div className="flex items-center gap-2">
          <Target className="h-4 w-4 text-emerald-400" />
          <h2 id="prediction-heading" className="text-sm font-bold tracking-wide text-white">
            Over Prediction
          </h2>
        </div>
        <span className="rounded bg-slate-800/90 px-2 py-0.5 font-mono text-[10px] font-semibold text-slate-300">
          10 exact · 3 adj · extras incl.
        </span>
      </div>

      <div className="space-y-4 p-4">
        {/* Active Upcoming Over Card */}
        {targetState.canPredict && targetState.targetOver !== null ? (
          <div className="rounded-xl border border-slate-800 bg-[#080f1e]/90 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-xs font-bold text-white">
                  Predict Innings {scoreboard.innings} · Over {targetState.targetOver}
                </p>
                <p className="mt-0.5 text-[11px] text-slate-400">
                  Total runs scored in Over {targetState.targetOver} (bat + extras)
                </p>
              </div>
              <div className="inline-flex items-center gap-1.5 rounded-full bg-amber-500/12 px-2.5 py-1 font-mono text-[11px] font-semibold text-amber-300 ring-1 ring-amber-500/30 tabular-nums">
                <Clock className="h-3 w-3" />
                {targetState.ballsUntilLock > 0 ? (
                  <span>
                    Locks in {targetState.ballsUntilLock} ball
                    {targetState.ballsUntilLock === 1 ? '' : 's'} (~
                    {Math.round(targetState.ballsUntilLock * 2.5)}s)
                  </span>
                ) : (
                  <span>Locking on next ball</span>
                )}
              </div>
            </div>

            {existingForTarget ? (
              <div className="mt-3 flex items-center justify-between gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5">
                <div className="flex items-center gap-2 text-xs font-semibold text-emerald-200">
                  <Lock className="h-4 w-4 text-emerald-400" />
                  <span>
                    Locked pick:{' '}
                    <strong className="font-mono text-white">{existingForTarget.bucket} runs</strong>
                  </span>
                </div>
                <span className="rounded-full bg-emerald-500/20 px-2 py-0.5 font-mono text-[10px] font-bold text-emerald-300">
                  LOCKED
                </span>
              </div>
            ) : (
              <>
                <div
                  role="radiogroup"
                  aria-label={`Select predicted runs for Over ${targetState.targetOver}`}
                  className="mt-3 grid grid-cols-3 gap-2"
                >
                  {BUCKET_OPTIONS.map((opt) => {
                    const isSelected = selectedBucket === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        role="radio"
                        aria-checked={isSelected}
                        onClick={() => {
                          setSelectedBucket(opt.value);
                          setFeedback(null);
                        }}
                        className={`flex flex-col items-center justify-center rounded-xl border px-2 py-2.5 text-center transition focus:outline-none focus:ring-2 focus:ring-emerald-400 ${
                          isSelected
                            ? 'border-emerald-400 bg-emerald-500/20 text-white shadow-sm shadow-emerald-500/20'
                            : 'border-slate-700/80 bg-[#0d1629] text-slate-300 hover:border-slate-600 hover:bg-slate-800/70'
                        }`}
                      >
                        <span className="font-mono text-sm font-bold">{opt.value}</span>
                        <span className="mt-0.5 text-[10px] text-slate-400">{opt.subtitle}</span>
                      </button>
                    );
                  })}
                </div>

                <div className="mt-3">
                  {user ? (
                    <button
                      type="button"
                      disabled={!selectedBucket || submitting}
                      onClick={() => void handleSubmit()}
                      className="flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 py-2 text-xs font-bold text-slate-950 transition hover:bg-emerald-400 focus:outline-none focus:ring-2 focus:ring-emerald-300 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {submitting ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Sparkles className="h-3.5 w-3.5" />
                      )}
                      <span>
                        {submitting
                          ? 'Locking Prediction...'
                          : selectedBucket
                            ? `Lock "${selectedBucket}" for Over ${targetState.targetOver}`
                            : 'Select a Runs Bucket Above'}
                      </span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => onOpenAuth('login')}
                      className="flex w-full items-center justify-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/12 px-4 py-2 text-xs font-bold text-emerald-300 transition hover:bg-emerald-500/20 focus:outline-none focus:ring-2 focus:ring-emerald-400"
                    >
                      <Lock className="h-3.5 w-3.5" />
                      <span>Sign in to Lock Prediction</span>
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        ) : (
          <div className="flex items-center gap-2 rounded-xl border border-slate-800 bg-[#080f1e]/80 px-3.5 py-3 text-xs text-slate-400">
            <Lock className="h-4 w-4 shrink-0 text-slate-500" />
            <span>{targetState.reason}</span>
          </div>
        )}

        {/* Feedback Alert */}
        {feedback && (
          <div
            role="status"
            aria-live="polite"
            className={`flex items-start gap-2 rounded-xl border px-3 py-2 text-xs ${
              feedback.type === 'success'
                ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-200'
                : 'border-rose-500/35 bg-rose-500/10 text-rose-200'
            }`}
          >
            {feedback.type === 'success' ? (
              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
            ) : (
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
            )}
            <span>{feedback.text}</span>
          </div>
        )}

        {/* User's Recent Predictions & Results */}
        <div>
          <div className="mb-2 flex items-center justify-between">
            <h3 className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
              Your Predictions
            </h3>
            {user && (
              <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                {predictions.length} total
              </span>
            )}
          </div>

          {!user ? (
            <p className="rounded-xl border border-slate-800/80 bg-[#080f1e]/60 px-3 py-3 text-center text-xs text-slate-400">
              Guests can watch live. Sign in to track predictions &amp; earn leaderboard points.
            </p>
          ) : loadingPredictions ? (
            <div className="flex items-center justify-center gap-2 py-5 text-xs text-slate-400">
              <Loader2 className="h-4 w-4 animate-spin text-emerald-400" />
              <span>Loading your predictions...</span>
            </div>
          ) : predictions.length === 0 ? (
            <p className="rounded-xl border border-slate-800/80 bg-[#080f1e]/60 px-3 py-3 text-center text-xs text-slate-400">
              No predictions yet. Pick a runs bucket before the next over starts!
            </p>
          ) : (
            <ul className="max-h-52 space-y-1.5 overflow-y-auto pr-0.5">
              {predictions.slice(0, 8).map((pred) => {
                const pill = getStatusPill(pred);
                return (
                  <li
                    key={pred.id}
                    className="flex items-center justify-between gap-2 rounded-xl border border-slate-800/80 bg-[#080f1e]/80 px-3 py-2 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="font-mono font-semibold text-slate-200 tabular-nums">
                        C{pred.cycleNumber} · Inn {pred.innings} · Ov {pred.over}
                      </p>
                      <p className="text-[11px] text-slate-400">
                        Pick <strong className="text-slate-200">{pred.bucket}</strong>
                        {pred.actualRuns !== null && pred.actualBucket !== null && (
                          <span>
                            {' '}
                            · Actual{' '}
                            <strong className="text-white">
                              {pred.actualRuns} ({pred.actualBucket})
                            </strong>
                          </span>
                        )}
                      </p>
                    </div>
                    <span
                      className={`shrink-0 rounded-full px-2 py-0.5 font-mono text-[10px] font-bold ring-1 ${pill.classes}`}
                    >
                      {pill.label}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </section>
  );
}
