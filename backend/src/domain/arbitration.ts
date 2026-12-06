import { directionToGreenPhase } from './safety.js';
import type {
  Direction,
  GreenPhase,
  JunctionState,
  TimingConfig,
} from './types.js';

export type ArbitrationResult =
  | {
      accepted: true;
      mode: 'MANUAL' | 'AUTOMATIC';
      targetPhase: GreenPhase | null;
      manualExpiresAt: Date | null;
      reason: string;
    }
  | {
      accepted: false;
      code: string;
      reason: string;
    };

export function arbitrateManualGreenRequest(
  state: JunctionState,
  direction: Direction,
  now: Date,
  timing: TimingConfig,
): ArbitrationResult {
  if (state.mode === 'DEGRADED' || state.controllerStatus !== 'ONLINE') {
    return {
      accepted: false,
      code: 'JUNCTION_DEGRADED',
      reason: 'Manual override is rejected while junction is in DEGRADED or OFFLINE state',
    };
  }

  if (state.mode === 'EMERGENCY') {
    return {
      accepted: false,
      code: 'EMERGENCY_ACTIVE',
      reason: 'Emergency preemption has strict priority over manual commands',
    };
  }

  if (state.pendingCommandId !== null) {
    return {
      accepted: false,
      code: 'CONTROLLER_COMMAND_PENDING',
      reason: 'Wait for active controller command acknowledgement before issuing a new manual override',
    };
  }

  const targetPhase = directionToGreenPhase(direction);

  if (
    (state.transitionStage === 'YELLOW' || state.transitionStage === 'ALL_RED') &&
    state.transitionTargetPhase !== targetPhase
  ) {
    return {
      accepted: false,
      code: 'TRANSITION_IN_PROGRESS',
      reason: 'Conflicting manual request rejected while safety clearance transition is active',
    };
  }

  return {
    accepted: true,
    mode: 'MANUAL',
    targetPhase,
    manualExpiresAt: new Date(now.getTime() + timing.manualOverrideDurationMs),
    reason: `Manual override granted for ${targetPhase}`,
  };
}

export function arbitrateReturnToAutomatic(
  state: JunctionState,
): ArbitrationResult {
  if (state.mode === 'DEGRADED') {
    return {
      accepted: false,
      code: 'JUNCTION_DEGRADED',
      reason: 'Cannot return to AUTOMATIC while junction is in DEGRADED fail-safe mode',
    };
  }

  if (state.mode === 'EMERGENCY') {
    return {
      accepted: false,
      code: 'EMERGENCY_ACTIVE',
      reason: 'Cannot return to AUTOMATIC while an emergency vehicle is active',
    };
  }

  return {
    accepted: true,
    mode: 'AUTOMATIC',
    targetPhase: null,
    manualExpiresAt: null,
    reason: 'Returned junction to AUTOMATIC scheduling mode',
  };
}

export function hasManualOverrideExpired(
  state: JunctionState,
  now: Date,
): boolean {
  return (
    state.mode === 'MANUAL' &&
    state.manualExpiresAt !== null &&
    now.getTime() >= state.manualExpiresAt.getTime()
  );
}
