import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, WifiOff } from 'lucide-react';
import { apiClient, ApiClientError } from './api/client';
import { AuditLogTable } from './components/AuditLogTable';
import { ControlPanel } from './components/ControlPanel';
import { CreateJunctionModal } from './components/CreateJunctionModal';
import { IntersectionView } from './components/IntersectionView';
import { OverviewBar } from './components/OverviewBar';
import {
  StressTestPanel,
  type StressTestItemResult,
} from './components/StressTestPanel';
import type {
  AuditLogRecord,
  ControllerAckStatus,
  Direction,
  JunctionDetailView,
  JunctionMode,
  PlcSimulationMode,
  VehicleType,
} from './types/interlock';

export function App() {
  const [junctions, setJunctions] = useState<JunctionDetailView[]>([]);
  const [selectedId, setSelectedId] = useState<string>('');
  const [auditLogs, setAuditLogs] = useState<AuditLogRecord[]>([]);
  const [eventTypeFilter, setEventTypeFilter] = useState<string>('');
  const [directionFilter, setDirectionFilter] = useState<Direction | ''>('');
  const [modeFilter, setModeFilter] = useState<JunctionMode | ''>('');
  const [isInitialLoading, setIsInitialLoading] = useState(true);
  const [isOffline, setIsOffline] = useState(false);
  const [isBusy, setIsBusy] = useState(false);
  const [isStressRunning, setIsStressRunning] = useState(false);
  const [stressResults, setStressResults] = useState<StressTestItemResult[]>([]);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);

  const sequenceMapRef = useRef<Map<string, number>>(new Map());

  const nextSequence = (vehicleId: string): number => {
    const next = (sequenceMapRef.current.get(vehicleId) ?? 0) + 1;
    sequenceMapRef.current.set(vehicleId, next);
    return next;
  };

  const fetchAll = useCallback(async () => {
    try {
      const list = await apiClient.listJunctions();
      setJunctions(list);
      setIsOffline(false);
      setLastUpdated(new Date());

      const activeId =
        list.find((item) => item.junction.id === selectedId)?.junction.id ??
        list[0]?.junction.id ??
        '';

      if (activeId && activeId !== selectedId) {
        setSelectedId(activeId);
      }

      if (activeId) {
        const logs = await apiClient.getAuditHistory(activeId, {
          eventType: eventTypeFilter || undefined,
          direction: directionFilter || undefined,
          mode: modeFilter || undefined,
          limit: 60,
        });
        setAuditLogs(logs);
      }
    } catch (error) {
      if (error instanceof ApiClientError) {
        setBannerError(`${error.code}: ${error.message}`);
      } else {
        setIsOffline(true);
      }
    } finally {
      setIsInitialLoading(false);
    }
  }, [selectedId, eventTypeFilter, directionFilter, modeFilter]);

  useEffect(() => {
    void fetchAll();
    const interval = setInterval(() => {
      void fetchAll();
    }, 1500);
    return () => clearInterval(interval);
  }, [fetchAll]);

  const activeDetail =
    junctions.find((item) => item.junction.id === selectedId) ?? junctions[0];

  const runAction = async (fn: () => Promise<void>) => {
    setBannerError(null);
    setIsBusy(true);
    try {
      await fn();
      await fetchAll();
    } catch (error) {
      setBannerError(
        error instanceof Error ? error.message : 'Action failed unexpectedly',
      );
    } finally {
      setIsBusy(false);
    }
  };

  const handleSendTelemetry = async (payload: {
    vehicleId: string;
    vehicleType: VehicleType;
    eventType: 'VEHICLE_ARRIVED' | 'VEHICLE_CLEARED';
    direction: Direction;
  }) => {
    if (!activeDetail) return;
    await runAction(async () => {
      await apiClient.sendTelemetry({
        event_id: `evt_${crypto.randomUUID()}`,
        junction_id: activeDetail.junction.id,
        vehicle_id: payload.vehicleId,
        vehicle_type: payload.vehicleType,
        event_type: payload.eventType,
        direction: payload.direction,
        sequence_no: nextSequence(payload.vehicleId),
        timestamp: new Date().toISOString(),
      });
    });
  };

  const handleManualGreen = async (direction: Direction) => {
    if (!activeDetail) return;
    await runAction(async () => {
      await apiClient.sendOperatorCommand(activeDetail.junction.id, {
        command: 'MANUAL_GREEN_REQUEST',
        direction,
        operator_id: 'console-operator',
      });
    });
  };

  const handleReturnAutomatic = async () => {
    if (!activeDetail) return;
    await runAction(async () => {
      await apiClient.sendOperatorCommand(activeDetail.junction.id, {
        command: 'RETURN_TO_AUTOMATIC',
        operator_id: 'console-operator',
      });
    });
  };

  const handleControllerAck = async (
    commandId: string,
    status: ControllerAckStatus,
    delayMs?: number,
  ) => {
    await runAction(async () => {
      await apiClient.sendControllerAck({
        command_id: commandId,
        status,
        delay_ms: delayMs,
      });
    });
  };

  const handleSetPlcMode = async (mode: PlcSimulationMode) => {
    if (!activeDetail) return;
    await runAction(async () => {
      await apiClient.setPlcMode(activeDetail.junction.id, mode);
    });
  };

  const handleRecover = async () => {
    if (!activeDetail) return;
    await runAction(async () => {
      await apiClient.recoverJunction(activeDetail.junction.id);
    });
  };

  const handleCreateJunction = async (code: string, name: string) => {
    setBannerError(null);
    setIsBusy(true);
    try {
      const created = await apiClient.createJunction(code, name);
      setSelectedId(created.junction.id);
      await fetchAll();
    } finally {
      setIsBusy(false);
    }
  };

  const handleRunStressTest = async () => {
    if (!activeDetail) return;
    setBannerError(null);
    setIsStressRunning(true);
    setStressResults([]);

    const burstId = Date.now().toString(36);
    const truckId = `TRK-${burstId}`;
    const emergencyId = `EMG-${burstId}`;
    const forkliftId = `FRK-${burstId}`;
    const sharedEventId = `evt_burst_${burstId}_dup`;
    const nowIso = new Date().toISOString();
    const junctionId = activeDetail.junction.id;

    const tasks: Array<{ label: string; run: () => Promise<string> }> = [
      {
        label: '1. Truck NORTH',
        run: async () => {
          const res = await apiClient.sendTelemetry({
            event_id: sharedEventId,
            junction_id: junctionId,
            vehicle_id: truckId,
            vehicle_type: 'TRUCK',
            event_type: 'VEHICLE_ARRIVED',
            direction: 'NORTH',
            sequence_no: nextSequence(truckId),
            timestamp: nowIso,
          });
          return res.status;
        },
      },
      {
        label: '2. Emergency EAST',
        run: async () => {
          const res = await apiClient.sendTelemetry({
            event_id: `evt_burst_${burstId}_em`,
            junction_id: junctionId,
            vehicle_id: emergencyId,
            vehicle_type: 'EMERGENCY',
            event_type: 'VEHICLE_ARRIVED',
            direction: 'EAST',
            sequence_no: nextSequence(emergencyId),
            timestamp: nowIso,
          });
          return res.status;
        },
      },
      {
        label: '3. Manual SOUTH',
        run: async () => {
          const res = await apiClient.sendOperatorCommand(junctionId, {
            command: 'MANUAL_GREEN_REQUEST',
            direction: 'SOUTH',
            operator_id: 'stress-test',
          });
          return `MODE:${res.junction.mode}`;
        },
      },
      {
        label: '4. Forklift WEST',
        run: async () => {
          const res = await apiClient.sendTelemetry({
            event_id: `evt_burst_${burstId}_frk`,
            junction_id: junctionId,
            vehicle_id: forkliftId,
            vehicle_type: 'FORKLIFT',
            event_type: 'VEHICLE_ARRIVED',
            direction: 'WEST',
            sequence_no: nextSequence(forkliftId),
            timestamp: nowIso,
          });
          return res.status;
        },
      },
      {
        label: '5. Duplicate Truck',
        run: async () => {
          const res = await apiClient.sendTelemetry({
            event_id: sharedEventId,
            junction_id: junctionId,
            vehicle_id: truckId,
            vehicle_type: 'TRUCK',
            event_type: 'VEHICLE_ARRIVED',
            direction: 'NORTH',
            sequence_no: 1,
            timestamp: nowIso,
          });
          return res.status;
        },
      },
    ];

    const settled = await Promise.all(
      tasks.map(async (task): Promise<StressTestItemResult> => {
        try {
          const outcome = await task.run();
          return { label: task.label, outcome, ok: true };
        } catch (error) {
          const message =
            error instanceof ApiClientError
              ? `${error.status} ${error.code}`
              : 'Request failed';
          return { label: task.label, outcome: message, ok: false };
        }
      }),
    );

    setStressResults(settled);
    await fetchAll();
    setIsStressRunning(false);
  };

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100">
      <OverviewBar
        junctions={junctions}
        selectedId={activeDetail?.junction.id ?? ''}
        onSelectJunction={(id) => {
          setSelectedId(id);
          setStressResults([]);
        }}
        onOpenCreateModal={() => setIsCreateOpen(true)}
        onManualRefresh={() => void fetchAll()}
        isOffline={isOffline}
        lastUpdated={lastUpdated}
      />

      <main className="mx-auto max-w-7xl space-y-5 px-4 py-5 sm:px-6">
        {isOffline && (
          <div
            role="alert"
            className="flex items-center justify-between gap-3 rounded border border-red-600/80 bg-red-950/70 px-4 py-3 text-sm text-red-200"
          >
            <div className="flex items-center gap-2">
              <WifiOff className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>
                Backend API is unreachable. Displaying last known state;
                polling will resume automatically once the server responds.
              </span>
            </div>
            <button
              type="button"
              onClick={() => void fetchAll()}
              className="rounded border border-red-400/60 px-2.5 py-1 text-xs font-medium hover:bg-red-900"
            >
              Retry
            </button>
          </div>
        )}

        {bannerError && (
          <div
            role="alert"
            className="flex items-center justify-between gap-3 rounded border border-amber-500/70 bg-amber-950/60 px-4 py-2.5 text-xs text-amber-200"
          >
            <div className="flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{bannerError}</span>
            </div>
            <button
              type="button"
              onClick={() => setBannerError(null)}
              className="font-mono text-[11px] underline"
            >
              Dismiss
            </button>
          </div>
        )}

        {isInitialLoading ? (
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            <div className="h-96 animate-pulse rounded-md border border-zinc-800 bg-zinc-900/60 lg:col-span-7" />
            <div className="h-96 animate-pulse rounded-md border border-zinc-800 bg-zinc-900/60 lg:col-span-5" />
          </div>
        ) : !activeDetail ? (
          <div className="rounded-md border border-zinc-800 bg-zinc-900/60 p-8 text-center">
            <p className="text-sm text-zinc-300">
              No junctions registered yet.
            </p>
            <button
              type="button"
              onClick={() => setIsCreateOpen(true)}
              className="mt-3 rounded border border-amber-500 bg-amber-500 px-4 py-2 text-xs font-semibold text-zinc-950"
            >
              Create First Junction
            </button>
          </div>
        ) : (
          <>
            <StressTestPanel
              detail={activeDetail}
              isRunning={isStressRunning}
              results={stressResults}
              onRunStressTest={handleRunStressTest}
            />

            <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
              <div className="lg:col-span-7">
                <IntersectionView detail={activeDetail} />
              </div>
              <div className="lg:col-span-5">
                <ControlPanel
                  detail={activeDetail}
                  isBusy={isBusy}
                  onSendTelemetry={handleSendTelemetry}
                  onManualGreen={handleManualGreen}
                  onReturnAutomatic={handleReturnAutomatic}
                  onControllerAck={handleControllerAck}
                  onSetPlcMode={handleSetPlcMode}
                  onRecover={handleRecover}
                />
              </div>
            </div>

            <AuditLogTable
              logs={auditLogs}
              eventTypeFilter={eventTypeFilter}
              directionFilter={directionFilter}
              modeFilter={modeFilter}
              onEventTypeChange={setEventTypeFilter}
              onDirectionChange={setDirectionFilter}
              onModeChange={setModeFilter}
            />
          </>
        )}
      </main>

      <CreateJunctionModal
        isOpen={isCreateOpen}
        isSubmitting={isBusy}
        onClose={() => setIsCreateOpen(false)}
        onCreate={handleCreateJunction}
      />
    </div>
  );
}
