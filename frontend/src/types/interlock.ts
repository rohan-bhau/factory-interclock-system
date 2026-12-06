export type Direction = 'NORTH' | 'SOUTH' | 'EAST' | 'WEST';
export type SignalColor = 'RED' | 'YELLOW' | 'GREEN';
export type SignalPhase =
  | 'ALL_RED'
  | 'NS_GREEN'
  | 'NS_YELLOW'
  | 'EW_GREEN'
  | 'EW_YELLOW';
export type JunctionMode = 'AUTOMATIC' | 'MANUAL' | 'EMERGENCY' | 'DEGRADED';
export type ControllerStatus = 'ONLINE' | 'OFFLINE' | 'DEGRADED';
export type TransitionStage =
  | 'IDLE'
  | 'YELLOW'
  | 'ALL_RED'
  | 'AWAITING_ACK'
  | 'RECOVERY_ALL_RED';
export type VehicleType =
  | 'EMERGENCY'
  | 'TRUCK'
  | 'FORKLIFT'
  | 'EMPLOYEE_VEHICLE';
export type TelemetryEventType = 'VEHICLE_ARRIVED' | 'VEHICLE_CLEARED';
export type ControllerAckStatus = 'ACK' | 'NACK' | 'OFFLINE' | 'DELAYED_ACK';
export type PlcSimulationMode =
  | 'AUTO_ACK'
  | 'MANUAL'
  | 'FORCE_NACK'
  | 'FORCE_OFFLINE'
  | 'DELAYED_ACK';

export interface SignalMap {
  NORTH: SignalColor;
  SOUTH: SignalColor;
  EAST: SignalColor;
  WEST: SignalColor;
}

export interface QueuedVehicle {
  vehicleId: string;
  vehicleType: VehicleType;
  direction: Direction;
  arrivedAt: string;
}

export interface DirectionQueueSummary {
  direction: Direction;
  count: number;
  hasEmergency: boolean;
  oldestArrivedAt: string | null;
  vehicles: QueuedVehicle[];
}

export interface PhaseScore {
  corridor: 'NORTH_SOUTH' | 'EAST_WEST';
  targetPhase: 'NS_GREEN' | 'EW_GREEN';
  directions: [Direction, Direction];
  queueCount: number;
  highestVehiclePriority: number;
  waitSeconds: number;
  starvationBonus: number;
  score: number;
  tieBreakerDirection: Direction;
}

export interface ControllerCommandRecord {
  id: string;
  commandId: string;
  junctionId: string;
  targetPhase: SignalPhase;
  desiredSignals: SignalMap;
  status: 'PENDING' | 'ACKED' | 'NACKED' | 'TIMED_OUT' | 'SUPERSEDED';
  acknowledgedPhase: SignalPhase | null;
  failureReason: string | null;
  sentAt: string;
  timeoutAt: string;
  ackedAt: string | null;
}

export interface JunctionState {
  id: string;
  code: string;
  name: string;
  mode: JunctionMode;
  desiredPhase: SignalPhase;
  actualPhase: SignalPhase;
  desiredSignals: SignalMap;
  actualSignals: SignalMap;
  controllerStatus: ControllerStatus;
  transitionStage: TransitionStage;
  transitionTargetPhase: 'NS_GREEN' | 'EW_GREEN' | null;
  transitionStartedAt: string | null;
  transitionDeadlineAt: string | null;
  phaseStartedAt: string;
  manualTargetPhase: 'NS_GREEN' | 'EW_GREEN' | null;
  manualExpiresAt: string | null;
  emergencyDirection: Direction | null;
  pendingCommandId: string | null;
  degradedReason: string | null;
  version: number;
}

export interface JunctionDetailView {
  junction: JunctionState;
  queues: DirectionQueueSummary[];
  totalQueued: number;
  scores: [PhaseScore, PhaseScore];
  pendingCommand: ControllerCommandRecord | null;
  recentCommands: ControllerCommandRecord[];
  plcSimulation: {
    mode: PlcSimulationMode;
    delayMs: number;
  };
  transitionRemainingMs: number | null;
}

export interface AuditLogRecord {
  id: string;
  junctionId: string;
  eventType: string;
  direction: Direction | null;
  vehicleId: string | null;
  mode: JunctionMode;
  result: string;
  details: Record<string, unknown>;
  createdAt: string;
}
