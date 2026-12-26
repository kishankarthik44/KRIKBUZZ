import { Database, FileText, Sparkles } from 'lucide-react';
import type { InningsSummaryRecord } from '@shared/types';

interface InningsSummariesPanelProps {
  summaries: InningsSummaryRecord[];
}

export function InningsSummariesPanel({ summaries }: InningsSummariesPanelProps) {
  if (summaries.length === 0) {
    return null;
  }

  return (
    <section
      aria-labelledby="innings-summary-heading"
      className="min-w-0 overflow-hidden rounded-2xl border border-slate-800/90 bg-[#0d1629]/95 shadow-xl shadow-black/30"
    >
      <div className="flex items-center justify-between gap-2 border-b border-slate-800/80 bg-[#0a1222] px-4 py-3">
        <div className="flex items-center gap-2">
          <FileText className="h-4 w-4 text-emerald-400" />
          <h2 id="innings-summary-heading" className="text-sm font-bold tracking-wide text-white">
            Innings Summaries
          </h2>
        </div>
        <span className="font-mono text-[10px] font-semibold uppercase tracking-wider text-slate-400">
          3 Grounded Highlights
        </span>
      </div>

      <div className="divide-y divide-slate-800/70">
        {summaries.slice(0, 3).map((summary) => (
          <article key={summary.id} className="space-y-2.5 p-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-[10px] font-bold text-slate-300">
                  Cycle #{summary.cycleNumber} · Inn {summary.inningsNumber}
                </span>
                <span className="font-bold text-white">
                  {summary.battingTeam}{' '}
                  <span className="font-mono text-emerald-400 tabular-nums">
                    {summary.totalRuns}/{summary.totalWickets}
                  </span>{' '}
                  <span className="font-mono text-slate-400 tabular-nums">
                    ({summary.overs} ov · RR {summary.runRate.toFixed(2)})
                  </span>
                </span>
              </div>

              {summary.aiStatus === 'COMPLETED' && !summary.isFallback ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-emerald-300 ring-1 ring-emerald-500/30">
                  <Sparkles className="h-3 w-3" />
                  AI Summary
                </span>
              ) : summary.aiStatus === 'FALLBACK' ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-slate-800 px-2 py-0.5 font-mono text-[10px] font-semibold text-slate-300 ring-1 ring-slate-700">
                  <Database className="h-3 w-3 text-amber-400" />
                  Verified Stats Fallback
                </span>
              ) : (
                <span className="rounded-full bg-amber-500/12 px-2 py-0.5 font-mono text-[10px] text-amber-300">
                  Summarizing...
                </span>
              )}
            </div>

            {summary.highlights.length > 0 ? (
              <ol className="space-y-1.5 pl-0 text-slate-300">
                {summary.highlights.map((line, i) => (
                  <li key={i} className="flex items-start gap-2 leading-relaxed">
                    <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-emerald-500/15 font-mono text-[10px] font-bold text-emerald-300">
                      {i + 1}
                    </span>
                    <span>{line}</span>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="text-slate-400">
                {summary.battingTeam} finished on {summary.totalRuns}/{summary.totalWickets} in{' '}
                {summary.overs} overs. Highlights are being prepared.
              </p>
            )}
          </article>
        ))}
      </div>
    </section>
  );
}
