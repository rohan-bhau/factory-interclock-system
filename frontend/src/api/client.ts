import { clientEnv } from '../config/env';
import type {
  AuditLogRecord,
  ControllerAckStatus,
  Direction,
  JunctionDetailView,
  JunctionMode,
  PlcSimulationMode,
  SignalPhase,
  TelemetryEventType,
  VehicleType,
} from '../types/interlock';

export class ApiClientError extends Error {
  public readonly status: number;
  public readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
  }
}

async function requestJson<T>(
  path: string,
  init?: RequestInit,
): Promise<T> {
  const response = await fetch(`${clientEnv.apiBaseUrl}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });

  const payload = (await response.json().catch(() => null)) as {
    data?: T;
    error?: { code?: string; message?: string };
  } | null;

  if (!response.ok) {
    throw new ApiClientError(
      response.status,
      payload?.error?.code ?? 'REQUEST_FAILED',
      payload?.error?.message ?? `Request failed with status ${response.status}`,
    );
  }

  if (!payload || payload.data === undefined) {
    throw new ApiClientError(500, 'EMPTY_RESPONSE', 'Server returned an empty payload');
  }

  return payload.data;
}

export const apiClient = {
  listJunctions(): Promise<JunctionDetailView[]> {
    return requestJson<JunctionDetailView[]>('/junctions');
  },

  getJunction(idOrCode: string): Promise<JunctionDetailView> {
    return requestJson<JunctionDetailView>(
      `/junctions/${encodeURIComponent(idOrCode)}`,
    );
  },

  createJunction(code: string, name: string): Promise<JunctionDetailView> {
    return requestJson<JunctionDetailView>('/junctions', {
      method: 'POST',
      body: JSON.stringify({ code, name }),
    });
  },

  sendTelemetry(payload: {
    event_id: string;
    junction_id: string;
    vehicle_id: string;
    vehicle_type: VehicleType;
    event_type: TelemetryEventType;
    direction: Direction;
    sequence_no: number;
    timestamp: string;
  }): Promise<{
    status: string;
    reason: string | null;
    junction: JunctionDetailView;
  }> {
    return requestJson('/telemetry/events', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  sendOperatorCommand(
    idOrCode: string,
    payload: {
      command: 'MANUAL_GREEN_REQUEST' | 'RETURN_TO_AUTOMATIC';
      direction?: Direction;
      operator_id?: string;
    },
  ): Promise<JunctionDetailView> {
    return requestJson<JunctionDetailView>(
      `/junctions/${encodeURIComponent(idOrCode)}/commands`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    );
  },

  sendControllerAck(payload: {
    command_id: string;
    status: ControllerAckStatus;
    acknowledged_phase?: SignalPhase;
    delay_ms?: number;
    reason?: string;
  }): Promise<{
    result: string;
    reason: string | null;
    junction: JunctionDetailView;
  }> {
    return requestJson('/controller/ack', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  setPlcMode(
    idOrCode: string,
    mode: PlcSimulationMode,
    delayMs?: number,
  ): Promise<JunctionDetailView> {
    return requestJson<JunctionDetailView>(
      `/junctions/${encodeURIComponent(idOrCode)}/controller-mode`,
      {
        method: 'POST',
        body: JSON.stringify({
          mode,
          ...(delayMs !== undefined ? { delay_ms: delayMs } : {}),
        }),
      },
    );
  },

  recoverJunction(idOrCode: string): Promise<JunctionDetailView> {
    return requestJson<JunctionDetailView>(
      `/junctions/${encodeURIComponent(idOrCode)}/recover`,
      {
        method: 'POST',
      },
    );
  },

  getAuditHistory(
    idOrCode: string,
    filters: {
      eventType?: string;
      direction?: Direction | '';
      mode?: JunctionMode | '';
      limit?: number;
    },
  ): Promise<AuditLogRecord[]> {
    const params = new URLSearchParams();
    if (filters.eventType) params.set('event_type', filters.eventType);
    if (filters.direction) params.set('direction', filters.direction);
    if (filters.mode) params.set('mode', filters.mode);
    if (filters.limit) params.set('limit', String(filters.limit));
    const qs = params.toString();
    return requestJson<AuditLogRecord[]>(
      `/junctions/${encodeURIComponent(idOrCode)}/history${qs ? `?${qs}` : ''}`,
    );
  },
};
