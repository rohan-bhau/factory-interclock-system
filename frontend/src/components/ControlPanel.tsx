import { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Hand,
  Radio,
  RotateCcw,
  Siren,
  Truck,
  WifiOff,
  XCircle,
} from 'lucide-react';
import type {
  ControllerAckStatus,
  Direction,
  JunctionDetailView,
  PlcSimulationMode,
  VehicleType,
} from '../types/interlock';

interface ControlPanelProps {
  detail: JunctionDetailView;
  isBusy: boolean;
  onSendTelemetry: (payload: {
    vehicleId: string;
    vehicleType: VehicleType;
    eventType: 'VEHICLE_ARRIVED' | 'VEHICLE_CLEARED';
    direction: Direction;
  }) => Promise<void>;
  onManualGreen: (direction: Direction) => Promise<void>;
  onReturnAutomatic: () => Promise<void>;
  onControllerAck: (
    commandId: string,
    status: ControllerAckStatus,
    delayMs?: number,
  ) => Promise<void>;
  onSetPlcMode: (mode: PlcSimulationMode) => Promise<void>;
  onRecover: () => Promise<void>;
}

const DIRECTIONS: Direction[] = ['NORTH', 'SOUTH', 'EAST', 'WEST'];
const VEHICLE_TYPES: VehicleType[] = [
  'TRUCK',
  'FORKLIFT',
  'EMPLOYEE_VEHICLE',
  'EMERGENCY',
];
const PLC_MODES: PlcSimulationMode[] = [
  'AUTO_ACK',
  'MANUAL',
  'FORCE_NACK',
  'FORCE_OFFLINE',
  'DELAYED_ACK',
];

export function ControlPanel({
  detail,
  isBusy,
  onSendTelemetry,
  onManualGreen,
  onReturnAutomatic,
  onControllerAck,
  onSetPlcMode,
  onRecover,
}: ControlPanelProps) {
  const [direction, setDirection] = useState<Direction>('NORTH');
  const [vehicleType, setVehicleType] = useState<VehicleType>('TRUCK');
  const [vehicleId, setVehicleId] = useState('VEH-101');

  const { junction, pendingCommand, plcSimulation } = detail;
  const isTransitioning = junction.transitionStage !== 'IDLE';
  const isDegraded =
    junction.mode === 'DEGRADED' || junction.controllerStatus !== 'ONLINE';
  const queuedIds = detail.queues.flatMap((q) =>
    q.vehicles.map((v) => ({ id: v.vehicleId, dir: v.direction, type: v.vehicleType })),
  );

  const handleArrive = async () => {
    const trimmed = vehicleId.trim() || `VEH-${Math.floor(Math.random() * 900 + 100)}`;
    await onSendTelemetry({
      vehicleId: trimmed,
      vehicleType,
      eventType: 'VEHICLE_ARRIVED',
      direction,
    });
    const nextNum = Math.floor(Math.random() * 900 + 100);
    setVehicleId(`VEH-${nextNum}`);
  };

  const handleEmergency = async () => {
    const emId = `AMB-${Math.floor(Math.random() * 900 + 100)}`;
    await onSendTelemetry({
      vehicleId: emId,
      vehicleType: 'EMERGENCY',
      eventType: 'VEHICLE_ARRIVED',
      direction,
    });
  };

  return (
    <section
      aria-label="Operator controls and PLC simulation"
      className="space-y-4 rounded-md border border-zinc-800 bg-zinc-900/70 p-4"
    >
      <div className="border-b border-zinc-800 pb-2.5">
        <h2 className="text-sm font-semibold uppercase tracking-wider text-zinc-200">
          Operator Controls &amp; Simulation
        </h2>
      </div>

      {/* Telemetry Injection */}
      <div className="space-y-2.5">
        <h3 className="text-xs font-medium uppercase tracking-wider text-zinc-400">
          1. Vehicle Telemetry
        </h3>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          <div>
            <label
              htmlFor="ctrl-vehicle-id"
              className="block text-[11px] text-zinc-400"
            >
              Vehicle ID
            </label>
            <input
              id="ctrl-vehicle-id"
              type="text"
              value={vehicleId}
              onChange={(event) => setVehicleId(event.target.value)}
              className="mt-1 w-full rounded border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 font-mono text-xs text-zinc-100"
            />
          </div>

          <div>
            <label
              htmlFor="ctrl-vehicle-type"
              className="block text-[11px] text-zinc-400"
            >
              Vehicle Type
            </label>
            <select
              id="ctrl-vehicle-type"
              value={vehicleType}
              onChange={(event) =>
                setVehicleType(event.target.value as VehicleType)
              }
              className="mt-1 w-full rounded border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 font-mono text-xs text-zinc-100"
            >
              {VEHICLE_TYPES.map((type) => (
                <option key={type} value={type}>
                  {type}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="ctrl-direction"
              className="block text-[11px] text-zinc-400"
            >
              Direction
            </label>
            <select
              id="ctrl-direction"
              value={direction}
              onChange={(event) => setDirection(event.target.value as Direction)}
              className="mt-1 w-full rounded border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 font-mono text-xs text-zinc-100"
            >
              {DIRECTIONS.map((dir) => (
                <option key={dir} value={dir}>
                  {dir}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={isBusy}
            onClick={() => void handleArrive()}
            className="inline-flex items-center gap-1.5 rounded border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-xs font-medium text-zinc-100 hover:bg-zinc-700 disabled:opacity-50"
          >
            <Truck className="h-3.5 w-3.5" aria-hidden="true" />
            Vehicle Arrived
          </button>

          <button
            type="button"
            disabled={isBusy}
            onClick={() => void handleEmergency()}
            className="inline-flex items-center gap-1.5 rounded border border-red-600/70 bg-red-950 px-3 py-1.5 text-xs font-medium text-red-200 hover:bg-red-900/70 disabled:opacity-50"
          >
            <Siren className="h-3.5 w-3.5" aria-hidden="true" />
            Trigger Emergency ({direction})
          </button>
        </div>

        {queuedIds.length > 0 && (
          <div className="pt-1">
            <p className="text-[11px] text-zinc-400">
              Clear queued vehicle:
            </p>
            <div className="mt-1 flex flex-wrap gap-1.5">
              {queuedIds.slice(0, 8).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  disabled={isBusy}
                  onClick={() =>
                    void onSendTelemetry({
                      vehicleId: item.id,
                      vehicleType: item.type,
                      eventType: 'VEHICLE_CLEARED',
                      direction: item.dir,
                    })
                  }
                  className="rounded border border-zinc-700 bg-zinc-950 px-2 py-1 font-mono text-[11px] text-zinc-300 hover:border-emerald-500/60 hover:text-emerald-300 disabled:opacity-50"
                >
                  Clear {item.id} ({item.dir})
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Manual Override */}
      <div className="space-y-2 border-t border-zinc-800 pt-3">
        <h3 className="text-xs font-medium uppercase tracking-wider text-zinc-400">
          2. Manual Override Arbitration
        </h3>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={isBusy || isTransitioning || isDegraded}
            onClick={() => void onManualGreen(direction)}
            className="inline-flex items-center gap-1.5 rounded border border-amber-500/50 bg-amber-950/60 px-3 py-1.5 text-xs font-medium text-amber-200 hover:bg-amber-900/50 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Hand className="h-3.5 w-3.5" aria-hidden="true" />
            Manual Green ({direction})
          </button>

          <button
            type="button"
            disabled={isBusy || junction.mode !== 'MANUAL'}
            onClick={() => void onReturnAutomatic()}
            className="inline-flex items-center gap-1.5 rounded border border-zinc-700 bg-zinc-950 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            Return to Automatic
          </button>
        </div>
      </div>

      {/* Controller Simulation */}
      <div className="space-y-2.5 border-t border-zinc-800 pt-3">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-medium uppercase tracking-wider text-zinc-400">
            3. PLC Controller Simulation
          </h3>
          <span className="font-mono text-[11px] text-zinc-400">
            Mode: <strong className="text-zinc-200">{plcSimulation.mode}</strong>
          </span>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {PLC_MODES.map((mode) => (
            <button
              key={mode}
              type="button"
              disabled={isBusy}
              onClick={() => void onSetPlcMode(mode)}
              className={`rounded border px-2 py-1 font-mono text-[11px] ${
                plcSimulation.mode === mode
                  ? 'border-amber-500 bg-amber-500/20 text-amber-200'
                  : 'border-zinc-800 bg-zinc-950 text-zinc-400 hover:border-zinc-600 hover:text-zinc-200'
              }`}
            >
              {mode}
            </button>
          ))}
        </div>

        {pendingCommand && (
          <div className="space-y-1.5 rounded border border-zinc-800 bg-zinc-950 p-2.5">
            <p className="font-mono text-[11px] text-zinc-300">
              Send explicit PLC response for{' '}
              <span className="text-sky-300">{pendingCommand.commandId}</span>:
            </p>
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void onControllerAck(pendingCommand.commandId, 'ACK')}
                className="inline-flex items-center gap-1 rounded border border-emerald-700 bg-emerald-950 px-2.5 py-1 font-mono text-[11px] text-emerald-200 hover:bg-emerald-900/60"
              >
                <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                ACK
              </button>
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void onControllerAck(pendingCommand.commandId, 'NACK')}
                className="inline-flex items-center gap-1 rounded border border-rose-700 bg-rose-950 px-2.5 py-1 font-mono text-[11px] text-rose-200 hover:bg-rose-900/60"
              >
                <XCircle className="h-3 w-3" aria-hidden="true" />
                NACK
              </button>
              <button
                type="button"
                disabled={isBusy}
                onClick={() =>
                  void onControllerAck(pendingCommand.commandId, 'OFFLINE')
                }
                className="inline-flex items-center gap-1 rounded border border-red-700 bg-red-950 px-2.5 py-1 font-mono text-[11px] text-red-200 hover:bg-red-900/60"
              >
                <WifiOff className="h-3 w-3" aria-hidden="true" />
                OFFLINE
              </button>
              <button
                type="button"
                disabled={isBusy}
                onClick={() =>
                  void onControllerAck(
                    pendingCommand.commandId,
                    'DELAYED_ACK',
                    1200,
                  )
                }
                className="inline-flex items-center gap-1 rounded border border-amber-700 bg-amber-950 px-2.5 py-1 font-mono text-[11px] text-amber-200 hover:bg-amber-900/60"
              >
                <Radio className="h-3 w-3" aria-hidden="true" />
                DELAYED ACK (1.2s)
              </button>
            </div>
          </div>
        )}

        {isDegraded && (
          <button
            type="button"
            disabled={isBusy}
            onClick={() => void onRecover()}
            className="inline-flex w-full items-center justify-center gap-2 rounded border border-amber-500 bg-amber-500/15 px-3 py-2 text-xs font-semibold text-amber-200 hover:bg-amber-500/25 disabled:opacity-50"
          >
            <AlertTriangle className="h-4 w-4" aria-hidden="true" />
            Initiate Safe ALL_RED Recovery
          </button>
        )}
      </div>
    </section>
  );
}
