import {
  assertNoConflictingGreens,
  assertSafeToIssueGreen,
  assertValidPhaseTransition,
  greenToYellowPhase,
  isControllerStateUncertain,
  isGreenPhase,
  phaseToSignals,
} from './safety.js';
import type {
  ControllerAckStatus,
  GreenPhase,
  JunctionState,
  SignalMap,
  SignalPhase,
  TimingConfig,
  TransitionStage,
} from './types.js';

export type TransitionPlan =
  | { kind: 'NOOP' }
  | { kind: 'BLOCKED'; reason: string }
  | {
      kind: 'ISSUE_COMMAND';
      nextDesiredPhase: SignalPhase;
      nextDesiredSignals: SignalMap;
      nextTransitionStage: TransitionStage;
      nextTransitionTargetPhase: GreenPhase | null;
      transitionStartedAt: Date | null;
      transitionDeadlineAt: Date | null;
    }
  | {
      kind: 'UPDATE_TARGET';
      nextTransitionTargetPhase: GreenPhase;
    }
  | {
      kind: 'COMPLETE_RECOVERY';
    };

export function planTransitionToGreen(
  state: JunctionState,
  targetPhase: GreenPhase,
  now: Date,
  timing: TimingConfig,
): TransitionPlan {
  if (
    state.mode === 'DEGRADED' ||
    state.controllerStatus !== 'ONLINE' ||
    state.pendingCommandId !== null
  ) {
    return {
      kind: 'BLOCKED',
      reason: 'Controller is degraded, offline, or has an unacknowledged command',
    };
  }

  if (state.desiredPhase !== state.actualPhase) {
    return {
      kind: 'BLOCKED',
      reason: 'Desired and actual controller phases have diverged',
    };
  }

  if (state.transitionStage === 'YELLOW' || state.transitionStage === 'ALL_RED') {
    if (state.transitionTargetPhase === targetPhase) {
      return { kind: 'NOOP' };
    }
    return {
      kind: 'UPDATE_TARGET',
      nextTransitionTargetPhase: targetPhase,
    };
  }

  if (state.actualPhase === targetPhase) {
    return { kind: 'NOOP' };
  }

  if (isGreenPhase(state.actualPhase)) {
    const yellowPhase = greenToYellowPhase(state.actualPhase);
    assertValidPhaseTransition(state.actualPhase, yellowPhase);
    // Clearance timer starts only after controller ACK confirms YELLOW.
    return {
      kind: 'ISSUE_COMMAND',
      nextDesiredPhase: yellowPhase,
      nextDesiredSignals: phaseToSignals(yellowPhase),
      nextTransitionStage: 'YELLOW',
      nextTransitionTargetPhase: targetPhase,
      transitionStartedAt: null,
      transitionDeadlineAt: null,
    };
  }

  if (state.actualPhase === 'ALL_RED') {
    assertSafeToIssueGreen(state, targetPhase);
    assertValidPhaseTransition('ALL_RED', targetPhase);
    return {
      kind: 'ISSUE_COMMAND',
      nextDesiredPhase: targetPhase,
      nextDesiredSignals: phaseToSignals(targetPhase),
      nextTransitionStage: 'IDLE',
      nextTransitionTargetPhase: null,
      transitionStartedAt: null,
      transitionDeadlineAt: null,
    };
  }

  // If stuck in a YELLOW phase while IDLE, move safely to ALL_RED first.
  assertValidPhaseTransition(state.actualPhase, 'ALL_RED');
  return {
    kind: 'ISSUE_COMMAND',
    nextDesiredPhase: 'ALL_RED',
    nextDesiredSignals: phaseToSignals('ALL_RED'),
    nextTransitionStage: 'ALL_RED',
    nextTransitionTargetPhase: targetPhase,
    transitionStartedAt: null,
    transitionDeadlineAt: null,
  };
}

export function planDeadlineAdvance(
  state: JunctionState,
  now: Date,
  timing: TimingConfig,
): TransitionPlan {
  if (!state.transitionDeadlineAt) {
    return { kind: 'NOOP' };
  }

  if (now.getTime() < state.transitionDeadlineAt.getTime()) {
    return { kind: 'NOOP' };
  }

  if (state.pendingCommandId !== null) {
    return {
      kind: 'BLOCKED',
      reason: 'Cannot advance transition while controller command is still pending',
    };
  }

  if (state.transitionStage === 'RECOVERY_ALL_RED') {
    if (state.actualPhase !== 'ALL_RED') {
      return {
        kind: 'BLOCKED',
        reason: 'Recovery clearance requires confirmed ALL_RED actual state',
      };
    }
    return { kind: 'COMPLETE_RECOVERY' };
  }

  if (isControllerStateUncertain(state)) {
    return {
      kind: 'BLOCKED',
      reason: 'Controller state is uncertain',
    };
  }

  if (state.transitionStage === 'YELLOW') {
    assertValidPhaseTransition(state.actualPhase, 'ALL_RED');
    // ALL_RED clearance timer starts only after controller ACK confirms ALL_RED.
    return {
      kind: 'ISSUE_COMMAND',
      nextDesiredPhase: 'ALL_RED',
      nextDesiredSignals: phaseToSignals('ALL_RED'),
      nextTransitionStage: 'ALL_RED',
      nextTransitionTargetPhase: state.transitionTargetPhase,
      transitionStartedAt: null,
      transitionDeadlineAt: null,
    };
  }

  if (state.transitionStage === 'ALL_RED') {
    if (!state.transitionTargetPhase) {
      return { kind: 'NOOP' };
    }
    assertSafeToIssueGreen(state, state.transitionTargetPhase);
    assertValidPhaseTransition('ALL_RED', state.transitionTargetPhase);
    return {
      kind: 'ISSUE_COMMAND',
      nextDesiredPhase: state.transitionTargetPhase,
      nextDesiredSignals: phaseToSignals(state.transitionTargetPhase),
      nextTransitionStage: 'IDLE',
      nextTransitionTargetPhase: null,
      transitionStartedAt: null,
      transitionDeadlineAt: null,
    };
  }

  return { kind: 'NOOP' };
}

export interface ControllerAckInput {
  commandId: string;
  status: ControllerAckStatus;
  acknowledgedPhase?: SignalPhase;
  reason?: string;
}

export interface CommandRecordSnapshot {
  commandId: string;
  targetPhase: SignalPhase;
  status: 'PENDING' | 'ACKED' | 'NACKED' | 'TIMED_OUT' | 'SUPERSEDED';
}

export type AckEvaluation =
  | { kind: 'IGNORED_DUPLICATE'; reason: string }
  | { kind: 'IGNORED_STALE'; reason: string }
  | {
      kind: 'APPLIED_ACK';
      actualPhase: SignalPhase;
      actualSignals: SignalMap;
      clearanceDeadline: Date | null;
    }
  | {
      kind: 'ENTER_DEGRADED';
      controllerStatus: 'OFFLINE' | 'DEGRADED';
      reason: string;
    };

export function evaluateControllerAck(
  state: JunctionState,
  command: CommandRecordSnapshot,
  input: ControllerAckInput,
  now: Date,
  timing: TimingConfig,
): AckEvaluation {
  if (command.status === 'ACKED') {
    return {
      kind: 'IGNORED_DUPLICATE',
      reason: `Command ${command.commandId} was already acknowledged`,
    };
  }

  if (command.status !== 'PENDING' || state.pendingCommandId !== command.commandId) {
    return {
      kind: 'IGNORED_STALE',
      reason: `Command ${command.commandId} is no longer the active pending command`,
    };
  }

  if (input.status === 'OFFLINE') {
    return {
      kind: 'ENTER_DEGRADED',
      controllerStatus: 'OFFLINE',
      reason: input.reason ?? 'Controller reported OFFLINE',
    };
  }

  if (input.status === 'NACK') {
    return {
      kind: 'ENTER_DEGRADED',
      controllerStatus: 'DEGRADED',
      reason: input.reason ?? 'Controller rejected command with NACK',
    };
  }

  const ackPhase = input.acknowledgedPhase ?? command.targetPhase;
  const ackSignals = phaseToSignals(ackPhase);
  assertNoConflictingGreens(ackSignals);

  if (ackPhase !== command.targetPhase) {
    return {
      kind: 'ENTER_DEGRADED',
      controllerStatus: 'DEGRADED',
      reason: `Acknowledged phase ${ackPhase} does not match desired phase ${command.targetPhase}`,
    };
  }

  let clearanceDeadline: Date | null = null;
  if (
    state.transitionStage === 'YELLOW' &&
    (ackPhase === 'NS_YELLOW' || ackPhase === 'EW_YELLOW')
  ) {
    clearanceDeadline = new Date(now.getTime() + timing.yellowDurationMs);
  } else if (
    (state.transitionStage === 'ALL_RED' ||
      state.transitionStage === 'RECOVERY_ALL_RED') &&
    ackPhase === 'ALL_RED'
  ) {
    clearanceDeadline = new Date(now.getTime() + timing.allRedDurationMs);
  }

  return {
    kind: 'APPLIED_ACK',
    actualPhase: ackPhase,
    actualSignals: ackSignals,
    clearanceDeadline,
  };
}
