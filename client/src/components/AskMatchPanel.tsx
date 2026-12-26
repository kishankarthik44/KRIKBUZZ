import { useCallback, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  Bot,
  Database,
  Loader2,
  Mic,
  MicOff,
  Send,
  ShieldAlert,
  Sparkles,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { AskMatchResponse, ScoreboardState } from '@shared/types';
import { useVoiceInput } from '../hooks/useVoiceInput';

interface AskMatchPanelProps {
  matchId: string;
  scoreboard: ScoreboardState;
  isOffline?: boolean;
}

interface ConversationTurn {
  id: string;
  question: string;
  viaVoice: boolean;
  response: AskMatchResponse;
  askedAt: string;
}

const SUGGESTED_QUESTIONS: readonly string[] = [
  'Who is the top scorer?',
  'Who has taken the most wickets?',
  'What is the current run rate?',
  'How many boundaries have been hit?',
  'What happened in the last over?',
  'How many runs are required to win?',
  'Who has the highest strike rate?',
];

function formatFactLabel(key: string): string {
  return key
    .replace(/([A-Z])/g, ' $1')
    .replace(/^./, (c) => c.toUpperCase())
    .trim();
}

export function AskMatchPanel({ matchId, scoreboard, isOffline = false }: AskMatchPanelProps) {
  const [question, setQuestion] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [history, setHistory] = useState<ConversationTurn[]>([]);

  const submitQuestionCore = useCallback(
    async (text: string, viaVoice: boolean, onAnswerReady?: (answer: string) => void) => {
      const trimmed = text.trim();
      if (!trimmed || loading) return;

      if (isOffline) {
        setError('Ask the Match requires a connection to query live PostgreSQL stats.');
        return;
      }

      setLoading(true);
      setError(null);

      try {
        const res = await fetch(`/api/matches/${encodeURIComponent(matchId)}/ask`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ question: trimmed }),
        });

        const body = (await res.json().catch(() => ({}))) as Partial<AskMatchResponse> & {
          message?: string;
          retryAfterMs?: number;
        };

        if (res.status === 429) {
          const retrySec = Math.max(1, Math.ceil((body.retryAfterMs ?? 10_000) / 1000));
          setError(`Rate limit reached for Ask the Match. Try again in ~${retrySec}s.`);
          return;
        }

        if (!res.ok || typeof body.answer !== 'string') {
          setError(body.message ?? 'Unable to answer your question right now.');
          return;
        }

        const turn: ConversationTurn = {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          question: trimmed,
          viaVoice,
          response: body as AskMatchResponse,
          askedAt: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        };

        setHistory((prev) => [turn, ...prev].slice(0, 12));
        setQuestion('');
        onAnswerReady?.(body.answer);
      } catch {
        setError('Network error reaching Ask the Match.');
      } finally {
        setLoading(false);
      }
    },
    [isOffline, loading, matchId],
  );

  const voice = useVoiceInput({
    onFinalTranscript: (transcript) => {
      setQuestion(transcript);
      void submitQuestionCore(transcript, true, (answer) => {
        if (voice.speakAnswers) {
          voice.speakText(answer);
        }
      });
    },
  });

  function submitQuestion(text: string): void {
    void submitQuestionCore(text, false, (answer) => {
      if (voice.speakAnswers) {
        voice.speakText(answer);
      }
    });
  }

  function handleFormSubmit(e: FormEvent): void {
    e.preventDefault();
    submitQuestion(question);
  }

  return (
    <section
      aria-labelledby="ask-match-heading"
      className="min-w-0 overflow-hidden rounded-2xl border border-slate-800/90 bg-[#0d1629]/95 shadow-xl shadow-black/30"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 bg-[#0a1222] px-3.5 py-3 sm:px-4">
        <div className="flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-emerald-400" />
          <h2 id="ask-match-heading" className="text-sm font-bold tracking-wide text-white">
            Ask the Match
          </h2>
        </div>

        <div className="flex items-center gap-1.5">
          {voice.isSpeechOutputSupported && (
            <button
              type="button"
              aria-pressed={voice.speakAnswers}
              onClick={() => voice.setSpeakAnswers(!voice.speakAnswers)}
              title={voice.speakAnswers ? 'Spoken answers ON' : 'Enable spoken answers'}
              className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10px] font-semibold ring-1 transition focus:outline-none focus:ring-2 focus:ring-emerald-400 ${
                voice.speakAnswers
                  ? 'bg-emerald-500/20 text-emerald-300 ring-emerald-500/40'
                  : 'bg-slate-800/90 text-slate-400 ring-slate-700 hover:text-slate-200'
              }`}
            >
              {voice.speakAnswers ? (
                <Volume2 className="h-3 w-3" />
              ) : (
                <VolumeX className="h-3 w-3" />
              )}
              <span>Voice Out</span>
            </button>
          )}
          <span className="rounded bg-emerald-500/12 px-2 py-0.5 font-mono text-[10px] font-semibold text-emerald-300 ring-1 ring-emerald-500/25 tabular-nums">
            Inn {scoreboard.innings} · {scoreboard.runs}/{scoreboard.wickets} ({scoreboard.overs})
          </span>
        </div>
      </div>

      <div className="space-y-3.5 p-3.5 sm:p-4">
        {/* Suggested Questions */}
        <div className="flex flex-wrap gap-1.5" aria-label="Suggested match questions">
          {SUGGESTED_QUESTIONS.map((q) => (
            <button
              key={q}
              type="button"
              disabled={loading || isOffline}
              onClick={() => submitQuestion(q)}
              className="rounded-lg border border-slate-700/80 bg-[#080f1e] px-2.5 py-1 text-left text-[11px] font-medium text-slate-300 transition hover:border-emerald-500/50 hover:text-emerald-200 focus:outline-none focus:ring-2 focus:ring-emerald-400 disabled:opacity-50"
            >
              {q}
            </button>
          ))}
        </div>

        {/* Question Input + Optional Voice Mic */}
        <form onSubmit={handleFormSubmit} className="flex items-center gap-1.5 sm:gap-2">
          <label htmlFor="ask-match-input" className="sr-only">
            Ask a factual question about the live match
          </label>
          <input
            id="ask-match-input"
            type="text"
            maxLength={300}
            placeholder={
              voice.isListening
                ? 'Listening... speak your question'
                : 'Ask about top scorer, run rate, last over...'
            }
            value={voice.isListening && voice.interimTranscript ? voice.interimTranscript : question}
            onChange={(e) => {
              setQuestion(e.target.value);
              if (error) setError(null);
              if (voice.voiceError) voice.clearVoiceError();
            }}
            className="min-w-0 flex-1 rounded-xl border border-slate-700 bg-[#080f1e] px-3 py-2 text-xs text-white placeholder-slate-500 focus:border-emerald-400 focus:outline-none focus:ring-2 focus:ring-emerald-500/30"
          />

          {voice.isSupported ? (
            <button
              type="button"
              disabled={loading || isOffline}
              aria-label={voice.isListening ? 'Stop voice input' : 'Ask by voice'}
              aria-pressed={voice.isListening}
              onClick={voice.isListening ? voice.stopListening : voice.startListening}
              title={voice.isListening ? 'Listening — click to stop' : 'Ask by voice'}
              className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border transition focus:outline-none focus:ring-2 focus:ring-emerald-400 disabled:opacity-50 ${
                voice.isListening
                  ? 'border-rose-400 bg-rose-500/20 text-rose-200'
                  : 'border-slate-700 bg-[#080f1e] text-slate-300 hover:border-emerald-500/50 hover:text-emerald-300'
              }`}
            >
              {voice.isListening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
            </button>
          ) : (
            <span
              title="Voice recognition is not supported in this browser; text input works normally."
              aria-label="Voice input unavailable in this browser"
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-slate-800 bg-[#080f1e]/60 text-slate-600"
            >
              <MicOff className="h-4 w-4" />
            </span>
          )}

          <button
            type="submit"
            disabled={question.trim().length < 2 || loading || isOffline}
            aria-label="Submit match question"
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-500 text-slate-950 transition hover:bg-emerald-400 focus:outline-none focus:ring-2 focus:ring-emerald-300 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
          </button>
        </form>

        {voice.isListening && (
          <p role="status" aria-live="polite" className="text-[11px] font-medium text-emerald-300">
            Listening for your cricket question...{' '}
            {voice.interimTranscript ? `"${voice.interimTranscript}"` : 'speak now'}
          </p>
        )}

        {(error || voice.voiceError) && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200"
          >
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
            <span>{error ?? voice.voiceError}</span>
          </div>
        )}

        {/* Conversation History */}
        {history.length === 0 ? (
          <div className="rounded-xl border border-slate-800/80 bg-[#080f1e]/60 px-3 py-4 text-center text-xs text-slate-400">
            <Bot className="mx-auto mb-1.5 h-5 w-5 text-slate-500" />
            <p className="font-medium text-slate-300">
              All statistical claims rendered from verified PostgreSQL facts
            </p>
            <p className="mt-0.5 text-[11px] text-slate-500">
              Tap a suggested question, type below, or use the mic when supported.
            </p>
          </div>
        ) : (
          <div className="max-h-72 space-y-2.5 overflow-y-auto pr-0.5">
            {history.map((turn) => {
              const { response } = turn;
              const claims =
                response.claims && response.claims.length > 0
                  ? response.claims
                  : Object.entries(response.facts)
                      .filter(([k, v]) => v !== null && k !== 'refusalReason' && k !== 'sequence')
                      .map(([k, v]) => ({ label: formatFactLabel(k), value: String(v) }));

              return (
                <article
                  key={turn.id}
                  className="space-y-2 rounded-xl border border-slate-800 bg-[#080f1e]/90 p-3 text-xs"
                >
                  <div className="flex items-start justify-between gap-2">
                    <p className="flex items-center gap-1.5 font-semibold text-emerald-300">
                      {turn.viaVoice && <Mic className="h-3 w-3 shrink-0" />}
                      <span>{turn.question}</span>
                    </p>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {voice.isSpeechOutputSupported && (
                        <button
                          type="button"
                          aria-label="Read answer aloud"
                          onClick={() => voice.speakText(response.answer)}
                          className="rounded p-0.5 text-slate-400 transition hover:bg-slate-800 hover:text-emerald-300"
                        >
                          <Volume2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                      <span className="font-mono text-[10px] text-slate-500 tabular-nums">
                        {turn.askedAt}
                      </span>
                    </div>
                  </div>

                  <p className="leading-relaxed text-slate-200">{response.answer}</p>

                  {/* Grounding & Source Badge */}
                  <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                    {!response.supported ? (
                      <span className="inline-flex items-center gap-1 rounded bg-amber-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-amber-300 ring-1 ring-amber-500/30">
                        <ShieldAlert className="h-3 w-3" />
                        Out of Scope
                      </span>
                    ) : response.isFallback ? (
                      <span className="inline-flex items-center gap-1 rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-300 ring-1 ring-slate-700">
                        <Database className="h-3 w-3 text-emerald-400" />
                        Server-Rendered Facts
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-emerald-300 ring-1 ring-emerald-500/30">
                        <Sparkles className="h-3 w-3" />
                        AI + Server Facts ({response.provider})
                      </span>
                    )}

                    <span className="font-mono text-[10px] text-slate-500 tabular-nums">
                      C{response.context.cycleNumber} · Inn {response.context.innings} ·{' '}
                      {response.context.score} ({response.context.overs})
                    </span>
                  </div>

                  {/* Verified Source Claims */}
                  {claims.length > 0 && (
                    <div className="flex flex-wrap gap-1 pt-0.5">
                      {claims.slice(0, 6).map((claim) => (
                        <span
                          key={claim.label}
                          className="rounded bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] text-slate-400 ring-1 ring-slate-800"
                        >
                          {claim.label}: <strong className="text-slate-200">{claim.value}</strong>
                        </span>
                      ))}
                    </div>
                  )}

                  {/* Relevant Ball References */}
                  {response.ballRefs.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1 pt-0.5">
                      <span className="font-mono text-[10px] text-slate-500">Balls:</span>
                      {response.ballRefs.slice(0, 5).map((ref) => (
                        <span
                          key={ref.seq}
                          title={ref.summary}
                          className="rounded bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300 ring-1 ring-emerald-500/20 tabular-nums"
                        >
                          #{ref.seq} ({ref.over}: {ref.label})
                        </span>
                      ))}
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
