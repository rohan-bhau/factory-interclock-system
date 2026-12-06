import { ShieldCheck, Zap } from 'lucide-react';
import type { JunctionDetailView } from '../types/interlock';

export interface StressTestItemResult {
  label: string;
  outcome: string;
  ok: boolean;
}

interface StressTestPanelProps {
  detail: JunctionDetailView;
  isRunning: boolean;
  results: StressTestItemResult[];
  onRunStressTest: () => Promise<void>;
}

export function StressTestPanel({
  detail,
  isRunning,
  results,
  onRunStressTest,
}: StressTestPanelProps) {
  const { junction } = detail;
  const invariantOk =
    !(
      (junction.actualSignals.NORTH !== 'RED' ||
        junction.actualSignals.SOUTH !== 'RED') &&
      (junction.actualSignals.EAST !== 'RED' ||
        junction.actualSignals.WEST !== 'RED')
    );

  return (
    <section
      aria-label="Concurrent stress test"
      className="rounded-md border border-amber-500/40 bg-zinc-900/80 p-4"
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-sm font-semibold uppercase tracking-wider text-amber-300">
            Concurrency &amp; Race-Condition Verification
          </h2>
          <p className="mt-1 text-xs text-zinc-400">
            Fires 5 simultaneous HTTP requests against{' '}
            <span className="font-mono text-zinc-200">{junction.code}</span>{' '}
            (Truck NORTH, Emergency EAST, Manual Override SOUTH, Forklift WEST,
            and Duplicate Truck event) to verify per-junction serialization.
          </p>
        </div>

        <button
          type="button"
          disabled={isRunning}
          onClick={() => void onRunStressTest()}
          className="inline-flex shrink-0 items-center justify-center gap-2 rounded border border-amber-400 bg-amber-500 px-4 py-2.5 text-xs font-bold tracking-wider text-zinc-950 hover:bg-amber-400 disabled:opacity-60"
        >
          <Zap className="h-4 w-4" aria-hidden="true" />
          {isRunning ? 'RUNNING BURST...' : 'RUN CONCURRENT STRESS TEST'}
        </button>
      </div>

      {results.length > 0 && (
        <div className="mt-4 space-y-2 border-t border-zinc-800 pt-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-mono text-zinc-300">
              Post-Burst State: Mode=<strong>{junction.mode}</strong> · Desired=
              <strong>{junction.desiredPhase}</strong> · Actual=
              <strong>{junction.actualPhase}</strong> · Queue=
              <strong>{detail.totalQueued}</strong>
            </span>
            <span className="inline-flex items-center gap-1 font-mono text-emerald-300">
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              {invariantOk ? 'No Conflicting Greens' : 'Invariant Violation'}
            </span>
          </div>

          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 lg:grid-cols-5">
            {results.map((item) => (
              <div
                key={item.label}
                className={`rounded border px-2.5 py-2 font-mono text-[11px] ${
                  item.ok
                    ? 'border-zinc-800 bg-zinc-950 text-zinc-200'
                    : 'border-amber-700/60 bg-amber-950/30 text-amber-200'
                }`}
              >
                <div className="font-semibold">{item.label}</div>
                <div className="mt-0.5 text-zinc-400">{item.outcome}</div>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
