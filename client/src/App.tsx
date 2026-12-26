import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertCircle,
  Loader2,
  MessageSquare,
  Sparkles,
  Target,
  Trophy,
  WifiOff,
} from 'lucide-react';
import type {
  ChatMessageRecord,
  InningsSummaryRecord,
  LeaderboardEntry,
  PredictionRecord,
  WsPredictionSettledMessage,
} from '@shared/types';
import { AskMatchPanel } from './components/AskMatchPanel';
import { AuthModal, type AuthModalMode } from './components/AuthModal';
import { BallFeed } from './components/BallFeed';
import { ChatPanel } from './components/ChatPanel';
import { Header } from './components/Header';
import { InningsSummariesPanel } from './components/InningsSummariesPanel';
import { LeaderboardPanel } from './components/LeaderboardPanel';
import { PredictionPanel } from './components/PredictionPanel';
import { RecentDeliveries } from './components/RecentDeliveries';
import { ScoreboardCard } from './components/ScoreboardCard';
import { useAuth } from './hooks/useAuth';
import { mergePredictionsList, useLiveMatch } from './hooks/useLiveMatch';
import { usePwaInstall } from './hooks/usePwaInstall';
import { formatCachedTimestamp } from './lib/offlineCache';

type MobileTab = 'feed' | 'ask' | 'predict' | 'chat' | 'leaderboard';

const MATCH_ID = 'demo';

export default function App() {
  const { user, token, login, signup, logout } = useAuth();
  const { canInstall, promptInstall } = usePwaInstall();

  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authModalMode, setAuthModalMode] = useState<AuthModalMode>('login');
  const [mobileTab, setMobileTab] = useState<MobileTab>('feed');

  const [predictions, setPredictions] = useState<PredictionRecord[]>([]);
  const [loadingPredictions, setLoadingPredictions] = useState(false);

  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [loadingLeaderboard, setLoadingLeaderboard] = useState(true);
  const [leaderboardError, setLeaderboardError] = useState<string | null>(null);

  const [chatMessages, setChatMessages] = useState<ChatMessageRecord[]>([]);
  const [loadingChat, setLoadingChat] = useState(true);
  const [chatError, setChatError] = useState<string | null>(null);
  const [moderationNotice, setModerationNotice] = useState<{
    provider: string;
    isAiModerated: boolean;
  } | null>(null);

  const [summaries, setSummaries] = useState<InningsSummaryRecord[]>([]);

  const [simulating, setSimulating] = useState(false);
  const [adminFeedback, setAdminFeedback] = useState<string | null>(null);

  const appendChatMessage = useCallback((incoming: ChatMessageRecord) => {
    setChatMessages((prev) => {
      if (prev.some((m) => m.id === incoming.id)) return prev;
      return [...prev, incoming].slice(-100);
    });
  }, []);

  const handlePredictionSettled = useCallback(
    (event: WsPredictionSettledMessage) => {
      if (!user) return;
      const mine = event.settlements.filter((s) => s.userId === user.id);
      if (mine.length > 0) {
        setPredictions((prev) => mergePredictionsList(prev, mine));
      }
    },
    [user],
  );

  const handleLeaderboardUpdate = useCallback((entries: LeaderboardEntry[]) => {
    setLeaderboard(entries);
    setLeaderboardError(null);
    setLoadingLeaderboard(false);
  }, []);

  const handleInningsSummary = useCallback((summary: InningsSummaryRecord) => {
    setSummaries((prev) => {
      const rest = prev.filter((item) => item.id !== summary.id);
      return [summary, ...rest].slice(0, 10);
    });
  }, []);

  const {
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
  } = useLiveMatch({
    matchId: MATCH_ID,
    onChatMessage: appendChatMessage,
    onPredictionSettled: handlePredictionSettled,
    onLeaderboardUpdate: handleLeaderboardUpdate,
    onInningsSummary: handleInningsSummary,
  });

  // Load initial public leaderboard, recent chat history, and persisted innings summaries
  useEffect(() => {
    let cancelled = false;

    async function loadPublicPanels(): Promise<void> {
      setLoadingLeaderboard(true);
      setLoadingChat(true);

      try {
        const [lbRes, chatRes, sumRes] = await Promise.all([
          fetch(`/api/matches/${encodeURIComponent(MATCH_ID)}/leaderboard`),
          fetch(`/api/matches/${encodeURIComponent(MATCH_ID)}/chat?limit=50`),
          fetch(`/api/matches/${encodeURIComponent(MATCH_ID)}/summaries?limit=5`),
        ]);

        if (cancelled) return;

        if (lbRes.ok) {
          const lbData = (await lbRes.json()) as { leaderboard: LeaderboardEntry[] };
          setLeaderboard(lbData.leaderboard);
          setLeaderboardError(null);
        } else {
          setLeaderboardError('Failed to load leaderboard.');
        }

        if (chatRes.ok) {
          const chatData = (await chatRes.json()) as {
            messages: ChatMessageRecord[];
            moderationNotice?: { provider: string; isAiModerated: boolean };
          };
          setChatMessages(chatData.messages);
          setModerationNotice(chatData.moderationNotice ?? null);
          setChatError(null);
        } else {
          setChatError('Failed to load chat history.');
        }

        if (sumRes.ok) {
          const sumData = (await sumRes.json()) as { summaries: InningsSummaryRecord[] };
          setSummaries(sumData.summaries);
        }
      } catch {
        if (!cancelled) {
          setLeaderboardError('Unable to load leaderboard while offline.');
          setChatError('Unable to load chat history while offline.');
        }
      } finally {
        if (!cancelled) {
          setLoadingLeaderboard(false);
          setLoadingChat(false);
        }
      }
    }

    if (!isOffline) {
      void loadPublicPanels();
    } else {
      setLoadingLeaderboard(false);
      setLoadingChat(false);
    }
    return () => {
      cancelled = true;
    };
  }, [isOffline]);

  // Load authenticated user's predictions whenever auth state changes
  useEffect(() => {
    if (!user || !token || isOffline) {
      if (!user || !token) setPredictions([]);
      setLoadingPredictions(false);
      return;
    }

    let cancelled = false;
    setLoadingPredictions(true);

    async function loadMyPredictions(): Promise<void> {
      try {
        const res = await fetch(`/api/matches/${encodeURIComponent(MATCH_ID)}/predictions/me`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (cancelled) return;
        if (res.ok) {
          const data = (await res.json()) as { predictions: PredictionRecord[] };
          setPredictions(data.predictions);
        }
      } finally {
        if (!cancelled) {
          setLoadingPredictions(false);
        }
      }
    }

    void loadMyPredictions();
    return () => {
      cancelled = true;
    };
  }, [isOffline, token, user]);

  const handleOpenAuth = useCallback((mode: AuthModalMode) => {
    setAuthModalMode(mode);
    setAuthModalOpen(true);
  }, []);

  const handlePredictionCreated = useCallback((created: PredictionRecord) => {
    setPredictions((prev) => mergePredictionsList(prev, [created]));
  }, []);

  const handleAdminSimulate = useCallback(async () => {
    if (!token || user?.role !== 'admin' || simulating) return;
    setSimulating(true);
    setAdminFeedback(null);
    try {
      const res = await fetch(`/api/matches/${encodeURIComponent(MATCH_ID)}/simulate`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ count: 1 }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { message?: string };
        setAdminFeedback(body.message ?? 'Simulation request rejected.');
      }
    } catch {
      setAdminFeedback('Network error triggering manual simulation.');
    } finally {
      setSimulating(false);
    }
  }, [simulating, token, user?.role]);

  return (
    <div className="flex min-h-screen flex-col overflow-x-hidden">
      <a
        href="#live-scoreboard"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-lg focus:bg-emerald-500 focus:px-3 focus:py-2 focus:text-xs focus:font-bold focus:text-slate-950"
      >
        Skip to live scoreboard
      </a>

      <Header
        status={status}
        isOffline={isOffline}
        reconnectAttempt={reconnectAttempt}
        cycleNumber={scoreboard?.cycleNumber ?? match?.currentCycleNumber ?? null}
        lastSeq={lastSeq}
        user={user}
        simulating={simulating}
        canInstallPwa={canInstall}
        onInstallPwa={() => void promptInstall()}
        onReconnect={reconnectNow}
        onOpenAuth={handleOpenAuth}
        onLogout={logout}
        onAdminSimulate={() => void handleAdminSimulate()}
      />

      <main
        id="live-scoreboard"
        className="mx-auto flex w-full max-w-7xl min-w-0 flex-1 flex-col gap-3.5 px-3 py-4 sm:gap-5 sm:px-6 sm:py-6"
      >
        {/* Offline Cached Scorecard Banner with explicit cached timestamp */}
        {isShowingCachedData && cachedAt && (
          <div
            role="status"
            aria-live="polite"
            className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/40 bg-amber-500/12 px-3.5 py-2.5 text-xs text-amber-100"
          >
            <div className="flex items-start gap-2">
              <WifiOff className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
              <div>
                <p className="font-semibold text-amber-200">
                  {isOffline
                    ? 'You are offline — showing last cached scorecard'
                    : 'Reconnecting to live stream — showing cached scorecard'}
                </p>
                <p className="mt-0.5 font-mono text-[11px] text-amber-200/80 tabular-nums">
                  Cached at {formatCachedTimestamp(cachedAt)} · Last Seq #{lastSeq} · Missed
                  deliveries will replay automatically once connected.
                </p>
              </div>
            </div>
            {!isOffline && (
              <button
                type="button"
                onClick={reconnectNow}
                className="shrink-0 rounded-lg bg-amber-500/25 px-2.5 py-1 text-xs font-semibold text-amber-100 hover:bg-amber-500/35"
              >
                Reconnect Now
              </button>
            )}
          </div>
        )}

        {error && !isOffline && (
          <div
            role="alert"
            className="flex items-center justify-between gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200 sm:text-sm"
          >
            <div className="flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0 text-amber-400" />
              <span>{error}</span>
            </div>
            <button
              type="button"
              onClick={reconnectNow}
              className="shrink-0 rounded-lg bg-amber-500/20 px-2.5 py-1 text-xs font-semibold text-amber-100 hover:bg-amber-500/30"
            >
              Reconnect
            </button>
          </div>
        )}

        {adminFeedback && (
          <div
            role="status"
            className="flex items-center justify-between gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-2 text-xs text-rose-200"
          >
            <span>{adminFeedback}</span>
            <button
              type="button"
              onClick={() => setAdminFeedback(null)}
              className="text-xs font-semibold underline"
            >
              Dismiss
            </button>
          </div>
        )}

        {!match || !scoreboard ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 rounded-2xl border border-slate-800/80 bg-[#0d1629]/70 py-20 text-center">
            <Loader2 className="h-7 w-7 animate-spin text-emerald-400" />
            <div>
              <p className="text-sm font-semibold text-white">
                Connecting to Krikbuzz Live Engine...
              </p>
              <p className="mt-1 text-xs text-slate-400">
                Loading live match scoreboard from PostgreSQL &amp; WebSocket stream
              </p>
            </div>
          </div>
        ) : (
          <>
            {/* Always-visible Scoreboard & Recent Strip */}
            <ScoreboardCard match={match} scoreboard={scoreboard} latestBall={latestBall} />
            <RecentDeliveries deliveries={scoreboard.recentDeliveries} />

            {/* Mobile Section Switcher (< lg) — compact 5 tabs designed cleanly down to 320px */}
            <nav
              aria-label="Match sections"
              className="grid grid-cols-5 gap-1 rounded-xl border border-slate-800 bg-[#0a1222] p-1 lg:hidden"
              role="tablist"
            >
              {[
                { id: 'feed' as const, label: 'Feed', icon: Activity },
                { id: 'ask' as const, label: 'Ask', icon: Sparkles },
                { id: 'predict' as const, label: 'Predict', icon: Target },
                { id: 'chat' as const, label: 'Chat', icon: MessageSquare },
                { id: 'leaderboard' as const, label: 'Ranks', icon: Trophy },
              ].map((tab) => {
                const Icon = tab.icon;
                const active = mobileTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setMobileTab(tab.id)}
                    className={`flex flex-col items-center justify-center gap-0.5 rounded-lg px-1 py-1.5 text-[10px] font-semibold transition focus:outline-none focus:ring-2 focus:ring-emerald-400 sm:flex-row sm:gap-1.5 sm:py-2 sm:text-xs ${
                      active
                        ? 'bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-500/40'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">{tab.label}</span>
                  </button>
                );
              })}
            </nav>

            {/* Responsive 2-Column Broadcast Studio Layout on Desktop, Tabbed on Mobile */}
            <div className="grid min-w-0 grid-cols-1 gap-4 sm:gap-5 lg:grid-cols-12 lg:items-start">
              {/* Left Column: Innings Summaries + Ball-by-Ball Commentary */}
              <div
                className={`min-w-0 space-y-4 sm:space-y-5 lg:col-span-7 ${
                  mobileTab === 'feed' ? 'block' : 'hidden lg:block'
                }`}
              >
                <InningsSummariesPanel summaries={summaries} />
                <BallFeed balls={balls} />
              </div>

              {/* Right Column: Ask the Match + Predictions + Chat + Leaderboard */}
              <div className="min-w-0 space-y-4 sm:space-y-5 lg:col-span-5">
                <div className={mobileTab === 'ask' ? 'block' : 'hidden lg:block'}>
                  <AskMatchPanel matchId={MATCH_ID} scoreboard={scoreboard} isOffline={isOffline} />
                </div>

                <div className={mobileTab === 'predict' ? 'block' : 'hidden lg:block'}>
                  <PredictionPanel
                    matchId={MATCH_ID}
                    scoreboard={scoreboard}
                    balls={balls}
                    user={user}
                    token={token}
                    predictions={predictions}
                    loadingPredictions={loadingPredictions}
                    onPredictionCreated={handlePredictionCreated}
                    onOpenAuth={handleOpenAuth}
                  />
                </div>

                <div className={mobileTab === 'chat' ? 'block' : 'hidden lg:block'}>
                  <ChatPanel
                    matchId={MATCH_ID}
                    messages={chatMessages}
                    loading={loadingChat}
                    loadError={chatError}
                    moderationNotice={moderationNotice}
                    connectionStatus={status}
                    user={user}
                    token={token}
                    onMessageSent={appendChatMessage}
                    onOpenAuth={handleOpenAuth}
                  />
                </div>

                <div className={mobileTab === 'leaderboard' ? 'block' : 'hidden lg:block'}>
                  <LeaderboardPanel
                    entries={leaderboard}
                    loading={loadingLeaderboard}
                    error={leaderboardError}
                    currentUserId={user?.id ?? null}
                  />
                </div>
              </div>
            </div>
          </>
        )}
      </main>

      <footer className="border-t border-slate-800/70 px-4 py-4 text-center text-xs text-slate-500">
        Krikbuzz Live · Installable T20 PWA · Grounded Stats, Voice Ask &amp; Race-Free Replay
      </footer>

      <AuthModal
        isOpen={authModalOpen}
        initialMode={authModalMode}
        onClose={() => setAuthModalOpen(false)}
        onLogin={login}
        onSignup={signup}
      />
    </div>
  );
}
