import type {
  Corridor,
  Direction,
  GreenPhase,
  JunctionState,
  SignalMap,
  SignalPhase,
} from './types.js';

export class SafetyInvariantError extends Error {
  public readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'SafetyInvariantError';
    this.code = code;
  }
}

const PHASE_SIGNAL_MAP: Record<SignalPhase, SignalMap> = {
  ALL_RED: { NORTH: 'RED', SOUTH: 'RED', EAST: 'RED', WEST: 'RED' },
  NS_GREEN: { NORTH: 'GREEN', SOUTH: 'GREEN', EAST: 'RED', WEST: 'RED' },
  NS_YELLOW: { NORTH: 'YELLOW', SOUTH: 'YELLOW', EAST: 'RED', WEST: 'RED' },
  EW_GREEN: { NORTH: 'RED', SOUTH: 'RED', EAST: 'GREEN', WEST: 'GREEN' },
  EW_YELLOW: { NORTH: 'RED', SOUTH: 'RED', EAST: 'YELLOW', WEST: 'YELLOW' },
};

const ALLOWED_PHASE_TRANSITIONS: Record<SignalPhase, readonly SignalPhase[]> = {
  ALL_RED: ['ALL_RED', 'NS_GREEN', 'EW_GREEN'],
  NS_GREEN: ['NS_GREEN', 'NS_YELLOW', 'ALL_RED'],
  NS_YELLOW: ['NS_YELLOW', 'ALL_RED'],
  EW_GREEN: ['EW_GREEN', 'EW_YELLOW', 'ALL_RED'],
  EW_YELLOW: ['EW_YELLOW', 'ALL_RED'],
};

export function phaseToSignals(phase: SignalPhase): SignalMap {
  return { ...PHASE_SIGNAL_MAP[phase] };
}

export function directionToGreenPhase(direction: Direction): GreenPhase {
  return direction === 'NORTH' || direction === 'SOUTH'
    ? 'NS_GREEN'
    : 'EW_GREEN';
}

export function corridorToGreenPhase(corridor: Corridor): GreenPhase {
  return corridor === 'NORTH_SOUTH' ? 'NS_GREEN' : 'EW_GREEN';
}

export function greenToYellowPhase(phase: GreenPhase): 'NS_YELLOW' | 'EW_YELLOW' {
  return phase === 'NS_GREEN' ? 'NS_YELLOW' : 'EW_YELLOW';
}

export function isGreenPhase(phase: SignalPhase): phase is GreenPhase {
  return phase === 'NS_GREEN' || phase === 'EW_GREEN';
}

export function signalsEqual(a: SignalMap, b: SignalMap): boolean {
  return (
    a.NORTH === b.NORTH &&
    a.SOUTH === b.SOUTH &&
    a.EAST === b.EAST &&
    a.WEST === b.WEST
  );
}

export function assertNoConflictingGreens(signals: SignalMap): void {
  const nsActive = signals.NORTH !== 'RED' || signals.SOUTH !== 'RED';
  const ewActive = signals.EAST !== 'RED' || signals.WEST !== 'RED';

  if (nsActive && ewActive) {
    throw new SafetyInvariantError(
      'CONFLICTING_CORRIDORS',
      'NORTH/SOUTH and EAST/WEST corridors cannot be active simultaneously',
    );
  }
}

export function assertValidPhaseTransition(
  from: SignalPhase,
  to: SignalPhase,
): void {
  if (isGreenPhase(from) && isGreenPhase(to) && from !== to) {
    throw new SafetyInvariantError(
      'DIRECT_GREEN_TO_GREEN_FORBIDDEN',
      `Direct transition from ${from} to ${to} is forbidden; YELLOW and ALL_RED clearance is mandatory`,
    );
  }

  const allowed = ALLOWED_PHASE_TRANSITIONS[from];
  if (!allowed.includes(to)) {
    throw new SafetyInvariantError(
      'INVALID_PHASE_TRANSITION',
      `Transition from ${from} to ${to} violates clearance sequence`,
    );
  }

  assertNoConflictingGreens(phaseToSignals(to));
}

export function isControllerStateUncertain(state: JunctionState): boolean {
  return (
    state.mode === 'DEGRADED' ||
    state.controllerStatus !== 'ONLINE' ||
    state.pendingCommandId !== null ||
    state.desiredPhase !== state.actualPhase ||
    !signalsEqual(state.desiredSignals, state.actualSignals)
  );
}

export function assertSafeToIssueGreen(
  state: JunctionState,
  targetPhase: GreenPhase,
): void {
  if (isControllerStateUncertain(state)) {
    throw new SafetyInvariantError(
      'CONTROLLER_STATE_UNCERTAIN',
      'Cannot issue a GREEN command while controller state is uncertain or degraded',
    );
  }

  if (state.actualPhase !== 'ALL_RED' && state.actualPhase !== targetPhase) {
    throw new SafetyInvariantError(
      'CLEARANCE_REQUIRED_BEFORE_GREEN',
      `Cannot issue ${targetPhase} directly from ${state.actualPhase}; must pass through YELLOW and ALL_RED`,
    );
  }

  assertNoConflictingGreens(phaseToSignals(targetPhase));
}
