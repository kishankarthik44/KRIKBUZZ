import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  Loader2,
  Lock,
  MessageSquare,
  Send,
  ShieldAlert,
} from 'lucide-react';
import type { AuthUser, ChatMessageRecord } from '@shared/types';
import type { ConnectionStatus } from '../hooks/useLiveMatch';

interface ChatPanelProps {
  matchId: string;
  messages: ChatMessageRecord[];
  loading: boolean;
  loadError: string | null;
  moderationNotice: { provider: string; isAiModerated: boolean } | null;
  connectionStatus: ConnectionStatus;
  user: AuthUser | null;
  token: string | null;
  onMessageSent: (message: ChatMessageRecord) => void;
  onOpenAuth: (mode: 'login' | 'signup') => void;
}

function formatChatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function ChatPanel({
  matchId,
  messages,
  loading,
  loadError,
  moderationNotice,
  connectionStatus,
  user,
  token,
  onMessageSent,
  onOpenAuth,
}: ChatPanelProps) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [alert, setAlert] = useState<{
    kind: 'rate_limit' | 'moderation' | 'error';
    text: string;
  } | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [messages.length]);

  async function handleSubmit(e: FormEvent): Promise<void> {
    e.preventDefault();
    if (!user || !token) {
      onOpenAuth('login');
      return;
    }

    const trimmed = text.trim();
    if (!trimmed || sending) return;

    setSending(true);
    setAlert(null);

    try {
      const res = await fetch(`/api/matches/${encodeURIComponent(matchId)}/chat`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ text: trimmed }),
      });

      const body = (await res.json().catch(() => ({}))) as {
        message?: ChatMessageRecord | string;
        error?: string;
        retryAfterMs?: number;
      };

      if (res.status === 429) {
        const retrySec = Math.max(1, Math.ceil((body.retryAfterMs ?? 5000) / 1000));
        setAlert({
          kind: 'rate_limit',
          text: `Slow down — max 5 messages per 10 seconds. Try again in ~${retrySec}s.`,
        });
        return;
      }

      if (res.status === 422) {
        setAlert({
          kind: 'moderation',
          text:
            typeof body.message === 'string'
              ? body.message
              : 'Message blocked by content moderation.',
        });
        return;
      }

      if (res.status === 503) {
        setAlert({
          kind: 'error',
          text:
            typeof body.message === 'string'
              ? body.message
              : 'AI chat moderation is temporarily unavailable. Your message was not posted.',
        });
        return;
      }

      if (!res.ok || !body.message || typeof body.message === 'string') {
        setAlert({
          kind: 'error',
          text: typeof body.message === 'string' ? body.message : 'Unable to send message.',
        });
        return;
      }

      onMessageSent(body.message);
      setText('');
    } catch {
      setAlert({
        kind: 'error',
        text: 'Network error while sending chat message.',
      });
    } finally {
      setSending(false);
    }
  }

  return (
    <section
      aria-labelledby="chat-heading"
      className="flex flex-col overflow-hidden rounded-2xl border border-slate-800/90 bg-[#0d1629]/95 shadow-xl shadow-black/30"
    >
      <div className="flex items-center justify-between gap-2 border-b border-slate-800/80 bg-[#0a1222] px-4 py-3">
        <div className="flex items-center gap-2">
          <MessageSquare className="h-4 w-4 text-emerald-400" />
          <h2 id="chat-heading" className="text-sm font-bold tracking-wide text-white">
            Live Fan Chat
          </h2>
        </div>
        <span
          className="rounded bg-slate-800/90 px-2 py-0.5 font-mono text-[10px] text-slate-400"
          title={
            moderationNotice?.isAiModerated
              ? `AI moderation active via ${moderationNotice.provider}`
              : 'AI chat moderation requires server LLM credentials; fails safely with HTTP 503 when unavailable.'
          }
        >
          {moderationNotice?.isAiModerated
            ? `AI Moderated (${moderationNotice.provider}) · 5/10s`
            : 'AI Mod Standby (503 safe-fail) · 5/10s'}
        </span>
      </div>

      {/* Messages Viewport */}
      <div
        ref={listRef}
        aria-live="polite"
        className="h-64 space-y-2.5 overflow-y-auto px-4 py-3 sm:h-72"
      >
        {loading ? (
          <div className="flex h-full items-center justify-center gap-2 text-xs text-slate-400">
            <Loader2 className="h-4 w-4 animate-spin text-emerald-400" />
            <span>Loading recent chat...</span>
          </div>
        ) : loadError ? (
          <div className="flex h-full items-center justify-center text-xs text-rose-300">
            {loadError}
          </div>
        ) : messages.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center text-center text-xs text-slate-500">
            <p className="font-medium text-slate-400">No chat messages yet</p>
            <p className="mt-1">Be the first fan to react to this match!</p>
          </div>
        ) : (
          messages.map((msg) => {
            const isOwn = user?.id === msg.userId;
            return (
              <div
                key={msg.id}
                className={`rounded-xl border px-3 py-2 text-xs ${
                  isOwn
                    ? 'border-emerald-500/25 bg-emerald-500/8'
                    : 'border-slate-800/80 bg-[#080f1e]/80'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <span className="font-semibold text-slate-200">{msg.userName}</span>
                    {msg.userRole === 'admin' && (
                      <span className="rounded bg-amber-500/20 px-1 py-0.5 font-mono text-[9px] font-bold uppercase text-amber-300">
                        ADMIN
                      </span>
                    )}
                  </div>
                  <span className="font-mono text-[10px] text-slate-500 tabular-nums">
                    {formatChatTime(msg.createdAt)}
                  </span>
                </div>
                {/* Rendered strictly as plain text (never dangerouslySetInnerHTML) to prevent XSS */}
                <p className="mt-1 break-words whitespace-pre-wrap leading-relaxed text-slate-300">
                  {msg.text}
                </p>
              </div>
            );
          })
        )}
      </div>

      {/* Feedback & Composer */}
      <div className="border-t border-slate-800/80 bg-[#0a1222]/90 p-3">
        {connectionStatus !== 'live' && (
          <p className="mb-2 text-[11px] text-amber-300">
            Live stream is {connectionStatus} — incoming messages will resume once connected.
          </p>
        )}

        {alert && (
          <div
            role="alert"
            className={`mb-2 flex items-start gap-2 rounded-xl border px-3 py-2 text-xs ${
              alert.kind === 'moderation'
                ? 'border-rose-500/40 bg-rose-500/10 text-rose-200'
                : 'border-amber-500/40 bg-amber-500/10 text-amber-200'
            }`}
          >
            {alert.kind === 'moderation' ? (
              <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
            ) : (
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
            )}
            <span>{alert.text}</span>
          </div>
        )}

        {user ? (
          <form onSubmit={(e) => void handleSubmit(e)} className="flex items-center gap-2">
            <label htmlFor="fan-chat-input" className="sr-only">
              Write a fan chat message
            </label>
            <input
              id="fan-chat-input"
              type="text"
              maxLength={500}
              placeholder="React to the match... (max 500 chars)"
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                if (alert) setAlert(null);
              }}
              className="min-w-0 flex-1 rounded-xl border border-slate-700 bg-[#080f1e] px-3 py-2 text-xs text-white placeholder-slate-500 focus:border-emerald-400 focus:outline-none focus:ring-2 focus:ring-emerald-500/30"
            />
            <button
              type="submit"
              disabled={!text.trim() || sending}
              aria-label="Send chat message"
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-500 text-slate-950 transition hover:bg-emerald-400 focus:outline-none focus:ring-2 focus:ring-emerald-300 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
            </button>
          </form>
        ) : (
          <button
            type="button"
            onClick={() => onOpenAuth('login')}
            className="flex w-full items-center justify-center gap-2 rounded-xl border border-slate-700 bg-[#080f1e] px-4 py-2 text-xs font-semibold text-slate-300 transition hover:border-emerald-500/40 hover:text-emerald-300 focus:outline-none focus:ring-2 focus:ring-emerald-400"
          >
            <Lock className="h-3.5 w-3.5" />
            <span>Sign in to post in Live Fan Chat</span>
          </button>
        )}
      </div>
    </section>
  );
}
