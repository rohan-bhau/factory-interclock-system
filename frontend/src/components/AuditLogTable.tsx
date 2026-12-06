import { Filter } from 'lucide-react';
import type {
  AuditLogRecord,
  Direction,
  JunctionMode,
} from '../types/interlock';

interface AuditLogTableProps {
  logs: AuditLogRecord[];
  eventTypeFilter: string;
  directionFilter: Direction | '';
  modeFilter: JunctionMode | '';
  onEventTypeChange: (value: string) => void;
  onDirectionChange: (value: Direction | '') => void;
  onModeChange: (value: JunctionMode | '') => void;
}

const EVENT_TYPES = [
  '',
  'VEHICLE_ARRIVED',
  'VEHICLE_CLEARED',
  'EMERGENCY_PREEMPTION',
  'EMERGENCY_CLEARED',
  'MANUAL_GREEN_REQUEST',
  'RETURN_TO_AUTOMATIC',
  'MANUAL_OVERRIDE_EXPIRED',
  'CONTROLLER_COMMAND_ISSUED',
  'CONTROLLER_ACK',
  'CONTROLLER_FAULT',
  'CONTROLLER_COMMAND_TIMEOUT',
  'SAFE_RECOVERY_INITIATED',
  'RECOVERY_COMPLETED',
];

const DIRECTIONS: Array<Direction | ''> = ['', 'NORTH', 'SOUTH', 'EAST', 'WEST'];
const MODES: Array<JunctionMode | ''> = [
  '',
  'AUTOMATIC',
  'MANUAL',
  'EMERGENCY',
  'DEGRADED',
];

export function AuditLogTable({
  logs,
  eventTypeFilter,
  directionFilter,
  modeFilter,
  onEventTypeChange,
  onDirectionChange,
  onModeChange,
}: AuditLogTableProps) {
  return (
    <section
      aria-label="Immutable audit history"
      className="rounded-md border border-zinc-800 bg-zinc-900/70 p-4"
    >
      <div className="flex flex-col gap-3 border-b border-zinc-800 pb-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-2">
          <Filter className="h-4 w-4 text-zinc-400" aria-hidden="true" />
          <h2 className="text-sm font-semibold uppercase tracking-wider text-zinc-200">
            Immutable Audit History
          </h2>
          <span className="rounded bg-zinc-950 px-2 py-0.5 font-mono text-xs text-zinc-400 border border-zinc-800">
            {logs.length}
          </span>
        </div>

        <div className="flex flex-wrap gap-2">
          <label htmlFor="filter-event" className="sr-only">
            Filter by event type
          </label>
          <select
            id="filter-event"
            value={eventTypeFilter}
            onChange={(event) => onEventTypeChange(event.target.value)}
            className="rounded border border-zinc-700 bg-zinc-950 px-2.5 py-1 font-mono text-xs text-zinc-200"
          >
            {EVENT_TYPES.map((type) => (
              <option key={type || 'ALL'} value={type}>
                {type || 'All Events'}
              </option>
            ))}
          </select>

          <label htmlFor="filter-direction" className="sr-only">
            Filter by direction
          </label>
          <select
            id="filter-direction"
            value={directionFilter}
            onChange={(event) =>
              onDirectionChange(event.target.value as Direction | '')
            }
            className="rounded border border-zinc-700 bg-zinc-950 px-2.5 py-1 font-mono text-xs text-zinc-200"
          >
            {DIRECTIONS.map((dir) => (
              <option key={dir || 'ALL'} value={dir}>
                {dir || 'All Directions'}
              </option>
            ))}
          </select>

          <label htmlFor="filter-mode" className="sr-only">
            Filter by mode
          </label>
          <select
            id="filter-mode"
            value={modeFilter}
            onChange={(event) =>
              onModeChange(event.target.value as JunctionMode | '')
            }
            className="rounded border border-zinc-700 bg-zinc-950 px-2.5 py-1 font-mono text-xs text-zinc-200"
          >
            {MODES.map((mode) => (
              <option key={mode || 'ALL'} value={mode}>
                {mode || 'All Modes'}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="mt-3 overflow-x-auto">
        <table className="w-full min-w-[680px] border-collapse text-left font-mono text-xs">
          <thead>
            <tr className="border-b border-zinc-800 text-[11px] uppercase text-zinc-400">
              <th className="py-2 pr-3">Timestamp</th>
              <th className="py-2 pr-3">Event Type</th>
              <th className="py-2 pr-3">Dir</th>
              <th className="py-2 pr-3">Vehicle</th>
              <th className="py-2 pr-3">Mode</th>
              <th className="py-2 pr-3">Result</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-800/70">
            {logs.length === 0 ? (
              <tr>
                <td colSpan={6} className="py-6 text-center text-zinc-500">
                  No audit events match the active filters.
                </td>
              </tr>
            ) : (
              logs.map((log) => (
                <tr key={log.id} className="hover:bg-zinc-950/60">
                  <td className="py-2 pr-3 text-zinc-400">
                    {new Date(log.createdAt).toLocaleTimeString()}
                  </td>
                  <td className="py-2 pr-3 text-zinc-100">{log.eventType}</td>
                  <td className="py-2 pr-3 text-zinc-300">
                    {log.direction ?? '--'}
                  </td>
                  <td className="py-2 pr-3 text-zinc-300">
                    {log.vehicleId ?? '--'}
                  </td>
                  <td className="py-2 pr-3 text-zinc-300">{log.mode}</td>
                  <td className="py-2 pr-3">
                    <span
                      className={`inline-block rounded px-1.5 py-0.5 text-[10px] border ${
                        log.result.includes('REJECT') ||
                        log.result.includes('NACK') ||
                        log.result.includes('OFFLINE') ||
                        log.result.includes('TIMEOUT')
                          ? 'border-rose-700/70 bg-rose-950 text-rose-200'
                          : log.result.includes('DUPLICATE') ||
                              log.result.includes('OUT_OF_ORDER') ||
                              log.result.includes('STALE')
                            ? 'border-amber-700/70 bg-amber-950 text-amber-200'
                            : 'border-emerald-800/70 bg-emerald-950/70 text-emerald-300'
                      }`}
                    >
                      {log.result}
                    </span>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
