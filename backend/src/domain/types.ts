export const DIRECTIONS = ['NORTH', 'SOUTH', 'EAST', 'WEST'] as const;
export type Direction = (typeof DIRECTIONS)[number];

export const CORRIDORS = ['NORTH_SOUTH', 'EAST_WEST'] as const;
export type Corridor = (typeof CORRIDORS)[number];

export const SIGNAL_COLORS = ['RED', 'YELLOW', 'GREEN'] as const;
export type SignalColor = (typeof SIGNAL_COLORS)[number];

export const SIGNAL_PHASES = [
  'ALL_RED',
  'NS_GREEN',
  'NS_YELLOW',
  'EW_GREEN',
  'EW_YELLOW',
] as const;
export type SignalPhase = (typeof SIGNAL_PHASES)[number];

export type GreenPhase = 'NS_GREEN' | 'EW_GREEN';

export const JUNCTION_MODES = [
  'AUTOMATIC',
  'MANUAL',
  'EMERGENCY',
  'DEGRADED',
] as const;
export type JunctionMode = (typeof JUNCTION_MODES)[number];

export const CONTROLLER_STATUSES = ['ONLINE', 'OFFLINE', 'DEGRADED'] as const;
export type ControllerStatus = (typeof CONTROLLER_STATUSES)[number];

export const TRANSITION_STAGES = [
  'IDLE',
  'YELLOW',
  'ALL_RED',
  'AWAITING_ACK',
  'RECOVERY_ALL_RED',
] as const;
export type TransitionStage = (typeof TRANSITION_STAGES)[number];

export const VEHICLE_TYPES = [
  'EMERGENCY',
  'TRUCK',
  'FORKLIFT',
  'EMPLOYEE_VEHICLE',
] as const;
export type VehicleType = (typeof VEHICLE_TYPES)[number];

export const TELEMETRY_EVENT_TYPES = [
  'VEHICLE_ARRIVED',
  'VEHICLE_CLEARED',
] as const;
export type TelemetryEventType = (typeof TELEMETRY_EVENT_TYPES)[number];

export const OPERATOR_COMMANDS = [
  'MANUAL_GREEN_REQUEST',
  'RETURN_TO_AUTOMATIC',
] as const;
export type OperatorCommandType = (typeof OPERATOR_COMMANDS)[number];

export const CONTROLLER_ACK_STATUSES = [
  'ACK',
  'NACK',
  'OFFLINE',
  'DELAYED_ACK',
] as const;
export type ControllerAckStatus = (typeof CONTROLLER_ACK_STATUSES)[number];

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
  arrivedAt: Date;
}

export interface TimingConfig {
  yellowDurationMs: number;
  allRedDurationMs: number;
  manualOverrideDurationMs: number;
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
  transitionTargetPhase: GreenPhase | null;
  transitionStartedAt: Date | null;
  transitionDeadlineAt: Date | null;
  phaseStartedAt: Date;
  manualTargetPhase: GreenPhase | null;
  manualExpiresAt: Date | null;
  emergencyDirection: Direction | null;
  pendingCommandId: string | null;
  degradedReason: string | null;
  version: number;
}

export interface PhaseScore {
  corridor: Corridor;
  targetPhase: GreenPhase;
  directions: readonly [Direction, Direction];
  queueCount: number;
  highestVehiclePriority: number;
  waitSeconds: number;
  starvationBonus: number;
  score: number;
  tieBreakerDirection: Direction;
}

export interface DirectionQueueSummary {
  direction: Direction;
  count: number;
  hasEmergency: boolean;
  oldestArrivedAt: Date | null;
  vehicles: QueuedVehicle[];
}
