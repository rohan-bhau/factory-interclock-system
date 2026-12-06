import type {
  ControllerAckStatus,
  SignalMap,
  SignalPhase,
} from '../domain/types.js';

export type PlcSimulationMode =
  | 'AUTO_ACK'
  | 'MANUAL'
  | 'FORCE_NACK'
  | 'FORCE_OFFLINE'
  | 'DELAYED_ACK';

export interface PlcCommandPayload {
  commandId: string;
  junctionId: string;
  targetPhase: SignalPhase;
  desiredSignals: SignalMap;
}

export interface PlcResponseCallbackPayload {
  commandId: string;
  status: ControllerAckStatus;
  acknowledgedPhase?: SignalPhase;
  reason?: string;
}

export type PlcResponseHandler = (
  payload: PlcResponseCallbackPayload,
) => Promise<void>;

export interface PlcAdapterOptions {
  autoAck: boolean;
  autoAckDelayMs: number;
}

export class PlcControllerAdapter {
  private readonly defaultMode: PlcSimulationMode;
  private readonly defaultDelayMs: number;
  private readonly junctionModes = new Map<
    string,
    { mode: PlcSimulationMode; delayMs: number }
  >();
  private readonly activeTimers = new Set<ReturnType<typeof setTimeout>>();
  private responseHandler: PlcResponseHandler | null = null;

  constructor(options: PlcAdapterOptions) {
    this.defaultMode = options.autoAck ? 'AUTO_ACK' : 'MANUAL';
    this.defaultDelayMs = options.autoAckDelayMs;
  }

  setResponseHandler(handler: PlcResponseHandler): void {
    this.responseHandler = handler;
  }

  setJunctionMode(
    junctionId: string,
    mode: PlcSimulationMode,
    delayMs?: number,
  ): void {
    this.junctionModes.set(junctionId, {
      mode,
      delayMs: delayMs ?? this.defaultDelayMs,
    });
  }

  getJunctionMode(junctionId: string): {
    mode: PlcSimulationMode;
    delayMs: number;
  } {
    return (
      this.junctionModes.get(junctionId) ?? {
        mode: this.defaultMode,
        delayMs: this.defaultDelayMs,
      }
    );
  }

  dispatchCommand(command: PlcCommandPayload): void {
    const config = this.getJunctionMode(command.junctionId);
    if (config.mode === 'MANUAL') {
      return;
    }

    const delayMs =
      config.mode === 'DELAYED_ACK'
        ? Math.max(config.delayMs, 500)
        : config.delayMs;

    const timer = setTimeout(() => {
      this.activeTimers.delete(timer);
      if (!this.responseHandler) {
        return;
      }

      if (config.mode === 'FORCE_NACK') {
        void this.responseHandler({
          commandId: command.commandId,
          status: 'NACK',
          reason: 'Simulated PLC NACK fault',
        });
        return;
      }

      if (config.mode === 'FORCE_OFFLINE') {
        void this.responseHandler({
          commandId: command.commandId,
          status: 'OFFLINE',
          reason: 'Simulated PLC OFFLINE fault',
        });
        return;
      }

      void this.responseHandler({
        commandId: command.commandId,
        status: config.mode === 'DELAYED_ACK' ? 'DELAYED_ACK' : 'ACK',
        acknowledgedPhase: command.targetPhase,
      });
    }, delayMs);

    this.activeTimers.add(timer);
  }

  scheduleDelayedResponse(
    payload: PlcResponseCallbackPayload,
    delayMs: number,
  ): void {
    const timer = setTimeout(() => {
      this.activeTimers.delete(timer);
      if (!this.responseHandler) {
        return;
      }
      void this.responseHandler(payload);
    }, delayMs);

    this.activeTimers.add(timer);
  }

  dispose(): void {
    for (const timer of this.activeTimers) {
      clearTimeout(timer);
    }
    this.activeTimers.clear();
  }
}
