import { AlertOctagon, Clock, ShieldAlert, ShieldCheck } from 'lucide-react';
import type {
  Direction,
  DirectionQueueSummary,
  JunctionDetailView,
  SignalColor,
} from '../types/interlock';

interface IntersectionViewProps {
  detail: JunctionDetailView;
}

function SignalLamp({
  color,
  label,
}: {
  color: SignalColor;
  label: string;
}) {
  const styles: Record<SignalColor, string> = {
    GREEN: 'bg-emerald-500 border-emerald-300 shadow-[0_0_10px_rgba(16,185,129,0.55)]',
    YELLOW: 'bg-amber-400 border-amber-200 shadow-[0_0_10px_rgba(251,191,36,0.55)]',
    RED: 'bg-red-500 border-red-300 shadow-[0_0_8px_rgba(239,68,68,0.45)]',
  };

  return (
    <div className="flex items-center gap-1.5">
      <span
        className={`h-3 w-3 rounded-full border ${styles[color]}`}
        aria-hidden="true"
      />
      <span className="font-mono text-xs text-zinc-300">
        {label}: <strong className="text-zinc-100">{color}</strong>
      </span>
    </div>
  );
}

function DirectionBayCard({
  direction,
  desired,
  actual,
  queue,
}: {
  direction: Direction;
  desired: SignalColor;
  actual: SignalColor;
  queue: DirectionQueueSummary;
}) {
  const diverged = desired !== actual;

  return (
    <div
      className={`rounded border p-3 ${
        queue.hasEmergency
          ? 'border-red-500/80 bg-red-950/30'
          : diverged
            ? 'border-amber-500/70 bg-amber-950/20'
            : 'border-zinc-800 bg-zinc-950/90'
      }`}
    >
      <div className="flex items-center justify-between">
        <span className="font-mono text-xs font-semibold tracking-wider text-zinc-200">
          {direction}
        </span>
        <span className="rounded bg-zinc-900 px-2 py-0.5 font-mono text-xs text-zinc-300 border border-zinc-800">
          Queue: {queue.count}
        </span>
      </div>

      <div className="mt-2.5 space-y-1.5">
        <SignalLamp color={desired} label="DES" />
        <SignalLamp color={actual} label="ACT" />
      </div>

      {diverged && (
        <p className="mt-2 font-mono text-[11px] text-amber-300">
          Awaiting PLC confirmation
        </p>
      )}

      <div className="mt-2.5 flex flex-wrap gap-1">
        {queue.vehicles.length === 0 ? (
          <span className="text-[11px] text-zinc-500">Corridor clear</span>
        ) : (
          queue.vehicles.slice(0, 4).map((vehicle) => (
            <span
              key={vehicle.vehicleId}
              className={`rounded px-1.5 py-0.5 font-mono text-[10px] border ${
                vehicle.vehicleType === 'EMERGENCY'
                  ? 'border-red-500/70 bg-red-950 text-red-200'
                  : vehicle.vehicleType === 'TRUCK'
                    ? 'border-amber-600/60 bg-amber-950/60 text-amber-200'
                    : 'border-zinc-700 bg-zinc-900 text-zinc-300'
              }`}
            >
              {vehicle.vehicleType === 'EMPLOYEE_VEHICLE'
                ? 'EMP'
                : vehicle.vehicleType.slice(0, 4)}
              :{vehicle.vehicleId}
            </span>
          ))
        )}
        {queue.vehicles.length > 4 && (
          <span className="font-mono text-[10px] text-zinc-400">
            +{queue.vehicles.length - 4} more
          </span>
        )}
      </div>
    </div>
  );
}

export function IntersectionView({ detail }: IntersectionViewProps) {
  const { junction, queues, scores, pendingCommand, transitionRemainingMs } = detail;
  const queueByDir = Object.fromEntries(
    queues.map((item) => [item.direction, item]),
  ) as Record<Direction, DirectionQueueSummary>;

  const hasConflict =
    (junction.actualSignals.NORTH !== 'RED' ||
      junction.actualSignals.SOUTH !== 'RED') &&
    (junction.actualSignals.EAST !== 'RED' ||
      junction.actualSignals.WEST !== 'RED');

  const statesMatch = junction.desiredPhase === junction.actualPhase;

  return (
    <section
      aria-label="Live intersection telemetry"
      className="rounded-md border border-zinc-800 bg-zinc-900/70 p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800 pb-3">
        <div>
          <h2 className="text-sm font-semibold uppercase tracking-wider text-zinc-200">
            {junction.code} · {junction.name}
          </h2>
          <p className="mt-0.5 font-mono text-xs text-zinc-400">
            Desired: <span className="text-zinc-100">{junction.desiredPhase}</span> ·
            Actual: <span className="text-zinc-100">{junction.actualPhase}</span> ·
            Stage: <span className="text-amber-300">{junction.transitionStage}</span>
          </p>
        </div>

        <div className="flex items-center gap-2">
          <span
            className={`inline-flex items-center gap-1 rounded border px-2 py-1 font-mono text-xs ${
              hasConflict
                ? 'border-red-500 bg-red-950 text-red-200'
                : 'border-emerald-700/60 bg-emerald-950/60 text-emerald-300'
            }`}
          >
            {hasConflict ? (
              <AlertOctagon className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            {hasConflict ? 'INTERLOCK VIOLATION' : 'INTERLOCK SAFE'}
          </span>
        </div>
      </div>

      {transitionRemainingMs !== null && (
        <div className="mt-3 flex items-center justify-between rounded border border-amber-500/40 bg-amber-950/30 px-3 py-2 font-mono text-xs text-amber-200">
          <span className="inline-flex items-center gap-1.5">
            <Clock className="h-3.5 w-3.5" aria-hidden="true" />
            Safety clearance ({junction.transitionStage})
            {junction.transitionTargetPhase
              ? ` -> ${junction.transitionTargetPhase}`
              : ''}
          </span>
          <span className="font-semibold">
            {(transitionRemainingMs / 1000).toFixed(1)}s remaining
          </span>
        </div>
      )}

      {pendingCommand && (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded border border-sky-500/40 bg-sky-950/30 px-3 py-2 font-mono text-xs text-sky-200">
          <span>
            Pending PLC Command: <strong>{pendingCommand.commandId}</strong> (
            {pendingCommand.targetPhase})
          </span>
          <span>Status: {pendingCommand.status}</span>
        </div>
      )}

      {junction.degradedReason && (
        <div className="mt-3 flex items-center gap-2 rounded border border-rose-500/60 bg-rose-950/50 px-3 py-2 text-xs text-rose-200">
          <ShieldAlert className="h-4 w-4 shrink-0 text-rose-400" aria-hidden="true" />
          <span>
            <strong>DEGRADED / FAIL-SAFE:</strong> {junction.degradedReason}
          </span>
        </div>
      )}

      <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="sm:col-start-2">
          <DirectionBayCard
            direction="NORTH"
            desired={junction.desiredSignals.NORTH}
            actual={junction.actualSignals.NORTH}
            queue={queueByDir.NORTH}
          />
        </div>

        <div className="sm:col-start-1 sm:row-start-2">
          <DirectionBayCard
            direction="WEST"
            desired={junction.desiredSignals.WEST}
            actual={junction.actualSignals.WEST}
            queue={queueByDir.WEST}
          />
        </div>

        <div className="flex flex-col items-center justify-center rounded border border-zinc-800 bg-zinc-950 p-4 text-center sm:col-start-2 sm:row-start-2">
          <span className="font-mono text-[11px] uppercase tracking-widest text-zinc-500">
            Interlock Core
          </span>
          <span className="mt-1 font-mono text-base font-bold text-zinc-100">
            {junction.actualPhase}
          </span>
          <span
            className={`mt-1 font-mono text-[11px] ${
              statesMatch ? 'text-emerald-400' : 'text-amber-300'
            }`}
          >
            {statesMatch ? 'SYNCED' : `DESIRED: ${junction.desiredPhase}`}
          </span>
          <span className="mt-2 rounded bg-zinc-900 px-2 py-0.5 font-mono text-[11px] text-zinc-400 border border-zinc-800">
            PLC: {junction.controllerStatus} ({detail.plcSimulation.mode})
          </span>
        </div>

        <div className="sm:col-start-3 sm:row-start-2">
          <DirectionBayCard
            direction="EAST"
            desired={junction.desiredSignals.EAST}
            actual={junction.actualSignals.EAST}
            queue={queueByDir.EAST}
          />
        </div>

        <div className="sm:col-start-2 sm:row-start-3">
          <DirectionBayCard
            direction="SOUTH"
            desired={junction.desiredSignals.SOUTH}
            actual={junction.actualSignals.SOUTH}
            queue={queueByDir.SOUTH}
          />
        </div>
      </div>

      <div className="mt-4 grid grid-cols-1 gap-2 border-t border-zinc-800 pt-3 sm:grid-cols-2">
        {scores.map((score) => (
          <div
            key={score.corridor}
            className="flex items-center justify-between rounded border border-zinc-800 bg-zinc-950/70 px-3 py-2 font-mono text-xs"
          >
            <div>
              <span className="text-zinc-300">{score.corridor}</span>
              <span className="ml-2 text-zinc-500">
                q={score.queueCount} prio={score.highestVehiclePriority} wait=
                {Math.round(score.waitSeconds)}s
              </span>
            </div>
            <span className="font-semibold text-amber-300">
              {score.score.toFixed(1)}
            </span>
          </div>
        ))}
      </div>
    </section>
  );
}
