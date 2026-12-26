import {
  Download,
  LogIn,
  LogOut,
  Play,
  Radio,
  RefreshCw,
  Shield,
  User,
  Wifi,
  WifiOff,
} from 'lucide-react';
import type { AuthUser } from '@shared/types';
import type { ConnectionStatus } from '../hooks/useLiveMatch';

interface HeaderProps {
  status: ConnectionStatus;
  isOffline: boolean;
  reconnectAttempt: number;
  cycleNumber: number | null;
  lastSeq: number;
  user: AuthUser | null;
  simulating: boolean;
  canInstallPwa: boolean;
  onInstallPwa: () => void;
  onReconnect: () => void;
  onOpenAuth: (mode: 'login' | 'signup') => void;
  onLogout: () => void;
  onAdminSimulate: () => void;
}

export function Header({
  status,
  isOffline,
  reconnectAttempt,
  cycleNumber,
  lastSeq,
  user,
  simulating,
  canInstallPwa,
  onInstallPwa,
  onReconnect,
  onOpenAuth,
  onLogout,
  onAdminSimulate,
}: HeaderProps) {
  const isLive = status === 'live' && !isOffline;
  const isReconnecting = !isOffline && (status === 'reconnecting' || status === 'connecting');

  return (
    <header className="sticky top-0 z-30 border-b border-slate-800/80 bg-[#070d1a]/92 backdrop-blur-md">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2.5 px-3 py-2.5 sm:gap-3 sm:px-6 sm:py-3">
        <div className="flex items-center gap-2.5 sm:gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-emerald-400 to-emerald-600 text-slate-950 shadow-lg shadow-emerald-500/25">
            <Radio className="h-5 w-5 stroke-[2.5]" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-base font-extrabold tracking-tight text-white sm:text-lg">
                KRIKBUZZ <span className="text-emerald-400">LIVE</span>
              </h1>
              <span className="hidden rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-bold tracking-wider text-emerald-300 ring-1 ring-emerald-500/30 sm:inline-block">
                T20 BROADCAST
              </span>
            </div>
            <p className="font-mono text-[11px] text-slate-400 tabular-nums">
              Match <span className="text-slate-200">demo</span>
              {cycleNumber !== null ? ` · Cycle #${cycleNumber}` : ''}
              {lastSeq > 0 ? ` · Seq #${lastSeq}` : ''}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
          {/* Connection status badge */}
          <div
            aria-live="polite"
            className={`flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold ring-1 transition-colors ${
              isLive
                ? 'bg-emerald-500/10 text-emerald-300 ring-emerald-500/30'
                : isReconnecting
                  ? 'bg-amber-500/10 text-amber-300 ring-amber-500/30'
                  : 'bg-rose-500/10 text-rose-300 ring-rose-500/30'
            }`}
          >
            {isLive ? (
              <>
                <span className="relative flex h-2 w-2">
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
                  <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-400" />
                </span>
                <Wifi className="hidden h-3.5 w-3.5 sm:inline" />
                <span>LIVE</span>
              </>
            ) : isReconnecting ? (
              <>
                <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                <span>
                  {status === 'connecting'
                    ? 'Connecting'
                    : `Reconnecting${reconnectAttempt > 1 ? ` (${reconnectAttempt})` : ''}`}
                </span>
              </>
            ) : (
              <>
                <WifiOff className="h-3.5 w-3.5" />
                <span>Offline</span>
              </>
            )}
          </div>

          {!isLive && !isOffline && (
            <button
              type="button"
              onClick={onReconnect}
              className="rounded-full bg-slate-800 px-2.5 py-1 text-xs font-medium text-slate-200 ring-1 ring-slate-700 transition hover:bg-slate-700 focus:outline-none focus:ring-2 focus:ring-emerald-400"
            >
              Retry
            </button>
          )}

          {/* Installable PWA button when browser supports install prompt */}
          {canInstallPwa && (
            <button
              type="button"
              onClick={onInstallPwa}
              className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/35 bg-emerald-500/12 px-2.5 py-1 text-xs font-semibold text-emerald-300 transition hover:bg-emerald-500/20 focus:outline-none focus:ring-2 focus:ring-emerald-400"
            >
              <Download className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Install App</span>
            </button>
          )}

          {/* Admin manual simulate trigger (server-verified admin role only) */}
          {user?.role === 'admin' && (
            <button
              type="button"
              onClick={onAdminSimulate}
              disabled={simulating}
              className="inline-flex items-center gap-1.5 rounded-full bg-amber-500/15 px-3 py-1 text-xs font-bold text-amber-200 ring-1 ring-amber-400/40 transition hover:bg-amber-500/25 focus:outline-none focus:ring-2 focus:ring-amber-300 disabled:opacity-60"
              title="Advance live match by 1 ball (Admin only)"
            >
              <Play className="h-3 w-3 fill-current" />
              <span>{simulating ? 'Simulating...' : '+1 Ball'}</span>
            </button>
          )}

          {/* Auth / Profile area */}
          {user ? (
            <div className="flex items-center gap-2 rounded-full border border-slate-700/80 bg-[#0d1629] py-1 pr-1.5 pl-2.5">
              <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-100">
                {user.role === 'admin' ? (
                  <Shield className="h-3.5 w-3.5 text-amber-400" />
                ) : (
                  <User className="h-3.5 w-3.5 text-emerald-400" />
                )}
                <span className="max-w-[100px] truncate">{user.name}</span>
              </span>
              <span
                className={`rounded-full px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase ${
                  user.role === 'admin'
                    ? 'bg-amber-500/20 text-amber-300'
                    : 'bg-emerald-500/15 text-emerald-300'
                }`}
              >
                {user.role}
              </span>
              <button
                type="button"
                onClick={onLogout}
                aria-label="Sign out"
                title="Sign out"
                className="rounded-full p-1 text-slate-400 transition hover:bg-slate-800 hover:text-white focus:outline-none focus:ring-2 focus:ring-emerald-400"
              >
                <LogOut className="h-3.5 w-3.5" />
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => onOpenAuth('login')}
                className="inline-flex items-center gap-1.5 rounded-full border border-slate-700 bg-slate-900/90 px-2.5 py-1 text-xs font-semibold text-slate-200 transition hover:border-slate-600 hover:bg-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-400 sm:px-3"
              >
                <LogIn className="h-3.5 w-3.5" />
                <span>Sign In</span>
              </button>
              <button
                type="button"
                onClick={() => onOpenAuth('signup')}
                className="rounded-full bg-emerald-500 px-2.5 py-1 text-xs font-bold text-slate-950 transition hover:bg-emerald-400 focus:outline-none focus:ring-2 focus:ring-emerald-300 sm:px-3"
              >
                Join Free
              </button>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
