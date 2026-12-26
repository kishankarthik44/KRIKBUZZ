import type { DeliveryOutcome, RecentDeliveryChip } from '@shared/types';

interface RecentDeliveriesProps {
  deliveries: RecentDeliveryChip[];
}

function getChipStyle(outcome: DeliveryOutcome, isWicket: boolean): string {
  if (isWicket) {
    return 'bg-rose-500/20 text-rose-200 ring-rose-500/50';
  }
  switch (outcome) {
    case 'SIX':
      return 'bg-amber-500/25 text-amber-200 ring-amber-400/60';
    case 'FOUR':
      return 'bg-emerald-500/25 text-emerald-200 ring-emerald-400/60';
    case 'WIDE':
      return 'bg-sky-500/20 text-sky-200 ring-sky-400/50';
    case 'NO_BALL':
      return 'bg-orange-500/20 text-orange-200 ring-orange-400/50';
    case 'DOT':
      return 'bg-slate-800/90 text-slate-400 ring-slate-700';
    default:
      return 'bg-slate-800/80 text-slate-100 ring-slate-600/80';
  }
}

export function RecentDeliveries({ deliveries }: RecentDeliveriesProps) {
  return (
    <section className="w-full min-w-0 overflow-hidden rounded-2xl border border-slate-800/90 bg-[#0d1629]/90 px-4 py-3.5 sm:px-5">
      <div className="flex min-w-0 flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex shrink-0 items-center gap-2">
          <span className="text-xs font-bold uppercase tracking-wider text-slate-400">
            Recent Deliveries
          </span>
          <span className="font-mono text-[11px] text-slate-500">
            (last {deliveries.length})
          </span>
        </div>

        {deliveries.length === 0 ? (
          <p className="text-xs text-slate-500">Waiting for first delivery...</p>
        ) : (
          <div className="flex w-full min-w-0 items-center gap-1.5 overflow-x-auto pb-1 sm:w-auto sm:pb-0">
            {deliveries.map((chip, idx) => {
              const isLatest = idx === deliveries.length - 1;
              return (
                <div
                  key={chip.seq}
                  title={`Over ${chip.over} · ${chip.outcome} (Seq #${chip.seq})`}
                  className={`flex h-8 min-w-8 shrink-0 items-center justify-center rounded-lg px-2 font-mono text-xs font-bold ring-1 transition ${getChipStyle(
                    chip.outcome,
                    chip.isWicket,
                  )} ${isLatest ? 'animate-ball-pop ring-2 ring-offset-1 ring-offset-[#0d1629]' : ''}`}
                >
                  {chip.label}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
