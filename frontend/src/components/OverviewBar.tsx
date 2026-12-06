import {
  Activity,
  AlertTriangle,
  Car,
  Cpu,
  GitBranch,
  Plus,
  RefreshCw,
} from 'lucide-react';
import type { JunctionDetailView, JunctionMode } from '../types/interlock';

interface OverviewBarProps {
  junctions: JunctionDetailView[];
  selectedId: string;
  onSelectJunction: (id: string) => void;
  onOpenCreateModal: () => void;
  onManualRefresh: () => void;
  isOffline: boolean;
  lastUpdated: Date | null;
}

const MODE_BADGE_STYLES: Record<JunctionMode, string> = {
  AUTOMATIC: 'bg-emerald-950 text-emerald-300 border-emerald-700/60',
  MANUAL: 'bg-amber-950 text-amber-300 border-amber-700/60',
  EMERGENCY: 'bg-red-950 text-red-300 border-red-700/80',
  DEGRADED: 'bg-rose-950 text-rose-200 border-rose-600/80',
};

export function OverviewBar({
  junctions,
  selectedId,
  onSelectJunction,
  onOpenCreateModal,
  onManualRefresh,
  isOffline,
  lastUpdated,
}: OverviewBarProps) {
  const activeTransitions = junctions.filter(
    (item) => item.junction.transitionStage !== 'IDLE',
  ).length;
  const totalQueued = junctions.reduce((sum, item) => sum + item.totalQueued, 0);
  const degradedCount = junctions.filter(
    (item) =>
      item.junction.mode === 'DEGRADED' ||
      item.junction.controllerStatus !== 'ONLINE',
  ).length;
  const selected =
    junctions.find((item) => item.junction.id === selectedId) ?? junctions[0];

  return (
    <header className="border-b border-zinc-800 bg-zinc-900/90">
      <div className="mx-auto max-w-7xl px-4 py-4 sm:px-6">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <div className="flex items-center gap-2.5">
              <span className="flex h-8 w-8 items-center justify-center rounded bg-amber-500/15 text-amber-400 border border-amber-500/30">
                <Cpu className="h-4 w-4" aria-hidden="true" />
              </span>
              <h1 className="text-lg font-semibold tracking-tight text-zinc-100">
                Factory Floor Interlock Console
              </h1>
              <span
                className={`inline-flex items-center gap-1.5 rounded px-2 py-0.5 text-xs font-medium border ${
                  isOffline
                    ? 'bg-red-950 text-red-300 border-red-700/70'
                    : 'bg-emerald-950 text-emerald-300 border-emerald-700/60'
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    isOffline ? 'bg-red-400' : 'bg-emerald-400'
                  }`}
                />
                {isOffline ? 'API OFFLINE' : 'LIVE POLLING'}
              </span>
            </div>
            <p className="mt-1 text-xs text-zinc-400">
              Corridor interlock supervisory control &amp; telemetry
              {lastUpdated
                ? ` · Synced ${lastUpdated.toLocaleTimeString()}`
                : ''}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="junction-switcher" className="sr-only">
              Active Junction
            </label>
            <select
              id="junction-switcher"
              value={selected?.junction.id ?? ''}
              onChange={(event) => onSelectJunction(event.target.value)}
              className="rounded border border-zinc-700 bg-zinc-950 px-3 py-1.5 text-sm font-medium text-zinc-100"
            >
              {junctions.map((item) => (
                <option key={item.junction.id} value={item.junction.id}>
                  {item.junction.code} — {item.junction.name}
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={onOpenCreateModal}
              className="inline-flex items-center gap-1.5 rounded border border-amber-500/50 bg-amber-500/10 px-3 py-1.5 text-sm font-medium text-amber-300 hover:bg-amber-500/20"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              New Junction
            </button>

            <button
              type="button"
              onClick={onManualRefresh}
              aria-label="Refresh telemetry"
              className="inline-flex items-center gap-1.5 rounded border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-sm text-zinc-300 hover:bg-zinc-800"
            >
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-5">
          <div className="rounded border border-zinc-800 bg-zinc-950/80 px-3 py-2.5">
            <div className="flex items-center justify-between text-xs text-zinc-400">
              <span>Junctions</span>
              <GitBranch className="h-3.5 w-3.5 text-zinc-500" aria-hidden="true" />
            </div>
            <p className="mt-1 font-mono text-lg font-semibold text-zinc-100">
              {junctions.length}
            </p>
          </div>

          <div className="rounded border border-zinc-800 bg-zinc-950/80 px-3 py-2.5">
            <div className="flex items-center justify-between text-xs text-zinc-400">
              <span>Active Mode</span>
              <Activity className="h-3.5 w-3.5 text-zinc-500" aria-hidden="true" />
            </div>
            <div className="mt-1">
              {selected ? (
                <span
                  className={`inline-block rounded border px-2 py-0.5 font-mono text-xs font-semibold ${
                    MODE_BADGE_STYLES[selected.junction.mode]
                  }`}
                >
                  {selected.junction.mode}
                </span>
              ) : (
                <span className="font-mono text-sm text-zinc-500">--</span>
              )}
            </div>
          </div>

          <div className="rounded border border-zinc-800 bg-zinc-950/80 px-3 py-2.5">
            <div className="flex items-center justify-between text-xs text-zinc-400">
              <span>Controller Health</span>
              <AlertTriangle
                className={`h-3.5 w-3.5 ${
                  degradedCount > 0 ? 'text-rose-400' : 'text-emerald-400'
                }`}
                aria-hidden="true"
              />
            </div>
            <p
              className={`mt-1 font-mono text-sm font-semibold ${
                degradedCount > 0 ? 'text-rose-300' : 'text-emerald-300'
              }`}
            >
              {degradedCount > 0
                ? `${degradedCount} DEGRADED`
                : 'ALL ONLINE'}
            </p>
          </div>

          <div className="rounded border border-zinc-800 bg-zinc-950/80 px-3 py-2.5">
            <div className="flex items-center justify-between text-xs text-zinc-400">
              <span>Active Transitions</span>
              <RefreshCw className="h-3.5 w-3.5 text-zinc-500" aria-hidden="true" />
            </div>
            <p className="mt-1 font-mono text-lg font-semibold text-zinc-100">
              {activeTransitions}
            </p>
          </div>

          <div className="col-span-2 rounded border border-zinc-800 bg-zinc-950/80 px-3 py-2.5 sm:col-span-1">
            <div className="flex items-center justify-between text-xs text-zinc-400">
              <span>Queued Vehicles</span>
              <Car className="h-3.5 w-3.5 text-zinc-500" aria-hidden="true" />
            </div>
            <p className="mt-1 font-mono text-lg font-semibold text-zinc-100">
              {totalQueued}
            </p>
          </div>
        </div>
      </div>
    </header>
  );
}
