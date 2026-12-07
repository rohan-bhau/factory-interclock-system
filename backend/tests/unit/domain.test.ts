import { describe, expect, it } from 'vitest';
import {
  arbitrateManualGreenRequest,
  arbitrateReturnToAutomatic,
  hasManualOverrideExpired,
} from '../../src/domain/arbitration.js';
import {
  assertNoConflictingGreens,
  assertSafeToIssueGreen,
  assertValidPhaseTransition,
  phaseToSignals,
  SafetyInvariantError,
} from '../../src/domain/safety.js';
import {
  scoreCorridor,
  selectNextPhase,
  VEHICLE_PRIORITY_WEIGHTS,
} from '../../src/domain/scheduler.js';
import {
  evaluateControllerAck,
  planDeadlineAdvance,
  planTransitionToGreen,
} from '../../src/domain/stateMachine.js';
import type {
  JunctionState,
  QueuedVehicle,
  TimingConfig,
} from '../../src/domain/types.js';

const TIMING: TimingConfig = {
  yellowDurationMs: 5000,
  allRedDurationMs: 2000,
  manualOverrideDurationMs: 300000,
};

function makeState(overrides: Partial<JunctionState> = {}): JunctionState {
  const phase = overrides.actualPhase ?? 'ALL_RED';
  const desiredPhase = overrides.desiredPhase ?? phase;
  return {
    id: 'junc-1',
    code: 'JUNCTION_A',
    name: 'Junction A',
    mode: 'AUTOMATIC',
    desiredPhase,
    actualPhase: phase,
    desiredSignals: phaseToSignals(desiredPhase),
    actualSignals: phaseToSignals(phase),
    controllerStatus: 'ONLINE',
    transitionStage: 'IDLE',
    transitionTargetPhase: null,
    transitionStartedAt: null,
    transitionDeadlineAt: null,
    phaseStartedAt: new Date('2026-12-07T00:00:00.000Z'),
    manualTargetPhase: null,
    manualExpiresAt: null,
    emergencyDirection: null,
    pendingCommandId: null,
    degradedReason: null,
    version: 1,
    ...overrides,
  };
}

describe('Safety invariants', () => {
  it('permits NS_GREEN and EW_GREEN independently', () => {
    expect(() => assertNoConflictingGreens(phaseToSignals('NS_GREEN'))).not.toThrow();
    expect(() => assertNoConflictingGreens(phaseToSignals('EW_GREEN'))).not.toThrow();
    expect(() => assertNoConflictingGreens(phaseToSignals('ALL_RED'))).not.toThrow();
  });

  it('rejects conflicting NORTH/SOUTH and EAST/WEST greens', () => {
    expect(() =>
      assertNoConflictingGreens({
        NORTH: 'GREEN',
        SOUTH: 'GREEN',
        EAST: 'GREEN',
        WEST: 'RED',
      }),
    ).toThrow(SafetyInvariantError);
  });

  it('forbids direct GREEN-to-GREEN transitions', () => {
    expect(() => assertValidPhaseTransition('NS_GREEN', 'EW_GREEN')).toThrow(
      /Direct transition/,
    );
    expect(() => assertValidPhaseTransition('EW_GREEN', 'NS_GREEN')).toThrow(
      /Direct transition/,
    );
  });

  it('enforces YELLOW -> ALL_RED -> GREEN clearance sequence', () => {
    expect(() => assertValidPhaseTransition('NS_GREEN', 'NS_YELLOW')).not.toThrow();
    expect(() => assertValidPhaseTransition('NS_YELLOW', 'ALL_RED')).not.toThrow();
    expect(() => assertValidPhaseTransition('ALL_RED', 'EW_GREEN')).not.toThrow();
    expect(() => assertValidPhaseTransition('NS_YELLOW', 'EW_GREEN')).toThrow(
      SafetyInvariantError,
    );
  });

  it('blocks GREEN commands when controller state is uncertain or degraded', () => {
    const pendingState = makeState({ pendingCommandId: 'cmd-1' });
    expect(() => assertSafeToIssueGreen(pendingState, 'NS_GREEN')).toThrow(
      SafetyInvariantError,
    );

    const degradedState = makeState({ mode: 'DEGRADED' });
    expect(() => assertSafeToIssueGreen(degradedState, 'NS_GREEN')).toThrow(
      SafetyInvariantError,
    );
  });
});

describe('Deterministic scheduler', () => {
  it('computes exact score with priority weights, wait cap, and starvation cap', () => {
    const now = new Date('2026-12-07T00:10:00.000Z');
    const vehicles: QueuedVehicle[] = [
      {
        vehicleId: 'v1',
        vehicleType: 'TRUCK',
        direction: 'NORTH',
        arrivedAt: new Date('2026-12-07T00:08:30.000Z'), // 90s wait
      },
      {
        vehicleId: 'v2',
        vehicleType: 'FORKLIFT',
        direction: 'SOUTH',
        arrivedAt: new Date('2026-12-07T00:09:30.000Z'), // 30s wait
      },
    ];

    const score = scoreCorridor('NORTH_SOUTH', vehicles, now);
    // (2 * 10) + 50 + (90 * 0.5) + (floor(90/30) * 20) = 20 + 50 + 45 + 60 = 175
    expect(VEHICLE_PRIORITY_WEIGHTS.TRUCK).toBe(50);
    expect(score.queueCount).toBe(2);
    expect(score.highestVehiclePriority).toBe(50);
    expect(score.waitSeconds).toBe(90);
    expect(score.starvationBonus).toBe(60);
    expect(score.score).toBe(175);
  });

  it('caps wait time at 300s and starvation bonus at 200', () => {
    const now = new Date('2026-12-07T00:20:00.000Z');
    const vehicles: QueuedVehicle[] = [
      {
        vehicleId: 'v1',
        vehicleType: 'EMPLOYEE_VEHICLE',
        direction: 'EAST',
        arrivedAt: new Date('2026-12-07T00:00:00.000Z'), // 1200s wait
      },
    ];

    const score = scoreCorridor('EAST_WEST', vehicles, now);
    // (1 * 10) + 10 + (300 * 0.5) + 200 = 370
    expect(score.starvationBonus).toBe(200);
    expect(score.score).toBe(370);
  });

  it('uses deterministic tie-breaker: oldest wait time then direction name', () => {
    const now = new Date('2026-12-07T00:01:00.000Z');
    const vehicles: QueuedVehicle[] = [
      {
        vehicleId: 'v1',
        vehicleType: 'TRUCK',
        direction: 'NORTH',
        arrivedAt: new Date('2026-12-07T00:00:30.000Z'),
      },
      {
        vehicleId: 'v2',
        vehicleType: 'TRUCK',
        direction: 'EAST',
        arrivedAt: new Date('2026-12-07T00:00:30.000Z'),
      },
    ];

    const decision = selectNextPhase(vehicles, now);
    // Identical score and wait time -> EAST < NORTH alphabetically -> EW_GREEN
    expect(decision.targetPhase).toBe('EW_GREEN');
    expect(decision.isEmergencyPreemption).toBe(false);
  });

  it('triggers immediate emergency preemption path over higher-count normal queues', () => {
    const now = new Date('2026-12-07T00:05:00.000Z');
    const vehicles: QueuedVehicle[] = [
      {
        vehicleId: 't1',
        vehicleType: 'TRUCK',
        direction: 'NORTH',
        arrivedAt: new Date('2026-12-07T00:00:00.000Z'),
      },
      {
        vehicleId: 'em1',
        vehicleType: 'EMERGENCY',
        direction: 'WEST',
        arrivedAt: new Date('2026-12-07T00:04:59.000Z'),
      },
    ];

    const decision = selectNextPhase(vehicles, now);
    expect(decision.isEmergencyPreemption).toBe(true);
    expect(decision.emergencyDirection).toBe('WEST');
    expect(decision.targetPhase).toBe('EW_GREEN');
  });
});

describe('State machine transitions and controller acknowledgements', () => {
  it('plans full GREEN -> YELLOW (5s on ACK) -> ALL_RED (2s on ACK) -> GREEN sequence', () => {
    const t0 = new Date('2026-12-07T00:00:00.000Z');
    const stateNs = makeState({ actualPhase: 'NS_GREEN', desiredPhase: 'NS_GREEN' });

    const toYellow = planTransitionToGreen(stateNs, 'EW_GREEN', t0, TIMING);
    expect(toYellow.kind).toBe('ISSUE_COMMAND');
    if (toYellow.kind !== 'ISSUE_COMMAND') return;

    expect(toYellow.nextDesiredPhase).toBe('NS_YELLOW');
    expect(toYellow.nextTransitionStage).toBe('YELLOW');
    // Clearance deadline must NOT start before controller ACK confirms YELLOW.
    expect(toYellow.transitionDeadlineAt).toBeNull();

    // Simulate a 1200ms delayed ACK for NS_YELLOW.
    const tYellowAck = new Date(t0.getTime() + 1200);
    const yellowAckEval = evaluateControllerAck(
      makeState({
        actualPhase: 'NS_GREEN',
        desiredPhase: 'NS_YELLOW',
        transitionStage: 'YELLOW',
        transitionTargetPhase: 'EW_GREEN',
        pendingCommandId: 'cmd-y',
      }),
      { commandId: 'cmd-y', targetPhase: 'NS_YELLOW', status: 'PENDING' },
      { commandId: 'cmd-y', status: 'ACK', acknowledgedPhase: 'NS_YELLOW' },
      tYellowAck,
      TIMING,
    );
    expect(yellowAckEval.kind).toBe('APPLIED_ACK');
    if (yellowAckEval.kind !== 'APPLIED_ACK') return;
    expect(yellowAckEval.clearanceDeadline?.getTime()).toBe(tYellowAck.getTime() + 5000);

    const stateYellow = makeState({
      actualPhase: 'NS_YELLOW',
      desiredPhase: 'NS_YELLOW',
      transitionStage: 'YELLOW',
      transitionTargetPhase: 'EW_GREEN',
      transitionStartedAt: tYellowAck,
      transitionDeadlineAt: yellowAckEval.clearanceDeadline,
    });

    // 4999ms after ACK: must not advance early.
    expect(
      planDeadlineAdvance(stateYellow, new Date(tYellowAck.getTime() + 4999), TIMING).kind,
    ).toBe('NOOP');

    // 5000ms after ACK: transitions to ALL_RED; deadline waits for ALL_RED ACK.
    const tYellowEnd = new Date(tYellowAck.getTime() + 5000);
    const toAllRed = planDeadlineAdvance(stateYellow, tYellowEnd, TIMING);
    expect(toAllRed.kind).toBe('ISSUE_COMMAND');
    if (toAllRed.kind !== 'ISSUE_COMMAND') return;

    expect(toAllRed.nextDesiredPhase).toBe('ALL_RED');
    expect(toAllRed.nextTransitionStage).toBe('ALL_RED');
    expect(toAllRed.transitionDeadlineAt).toBeNull();

    const tAllRedAck = new Date(tYellowEnd.getTime() + 800);
    const allRedAckEval = evaluateControllerAck(
      makeState({
        actualPhase: 'NS_YELLOW',
        desiredPhase: 'ALL_RED',
        transitionStage: 'ALL_RED',
        transitionTargetPhase: 'EW_GREEN',
        pendingCommandId: 'cmd-ar',
      }),
      { commandId: 'cmd-ar', targetPhase: 'ALL_RED', status: 'PENDING' },
      { commandId: 'cmd-ar', status: 'ACK', acknowledgedPhase: 'ALL_RED' },
      tAllRedAck,
      TIMING,
    );
    expect(allRedAckEval.kind).toBe('APPLIED_ACK');
    if (allRedAckEval.kind !== 'APPLIED_ACK') return;
    expect(allRedAckEval.clearanceDeadline?.getTime()).toBe(tAllRedAck.getTime() + 2000);

    const stateAllRed = makeState({
      actualPhase: 'ALL_RED',
      desiredPhase: 'ALL_RED',
      transitionStage: 'ALL_RED',
      transitionTargetPhase: 'EW_GREEN',
      transitionStartedAt: tAllRedAck,
      transitionDeadlineAt: allRedAckEval.clearanceDeadline,
    });

    // 1999ms after ALL_RED ACK: must not advance early.
    expect(
      planDeadlineAdvance(stateAllRed, new Date(tAllRedAck.getTime() + 1999), TIMING).kind,
    ).toBe('NOOP');

    // 2000ms after ALL_RED ACK: issues EW_GREEN.
    const tAllRedEnd = new Date(tAllRedAck.getTime() + 2000);
    const toEwGreen = planDeadlineAdvance(stateAllRed, tAllRedEnd, TIMING);
    expect(toEwGreen.kind).toBe('ISSUE_COMMAND');
    if (toEwGreen.kind !== 'ISSUE_COMMAND') return;
    expect(toEwGreen.nextDesiredPhase).toBe('EW_GREEN');
    expect(toEwGreen.nextTransitionStage).toBe('IDLE');
  });

  it('handles ACK, NACK, OFFLINE, mismatched phase, duplicate ACK, and stale ACK', () => {
    const now = new Date('2026-12-07T00:00:00.000Z');
    const state = makeState({
      desiredPhase: 'NS_GREEN',
      actualPhase: 'ALL_RED',
      pendingCommandId: 'cmd-1',
    });

    const validAck = evaluateControllerAck(
      state,
      { commandId: 'cmd-1', targetPhase: 'NS_GREEN', status: 'PENDING' },
      { commandId: 'cmd-1', status: 'ACK', acknowledgedPhase: 'NS_GREEN' },
      now,
      TIMING,
    );
    expect(validAck.kind).toBe('APPLIED_ACK');

    const mismatch = evaluateControllerAck(
      state,
      { commandId: 'cmd-1', targetPhase: 'NS_GREEN', status: 'PENDING' },
      { commandId: 'cmd-1', status: 'ACK', acknowledgedPhase: 'EW_GREEN' },
      now,
      TIMING,
    );
    expect(mismatch.kind).toBe('ENTER_DEGRADED');

    const nack = evaluateControllerAck(
      state,
      { commandId: 'cmd-1', targetPhase: 'NS_GREEN', status: 'PENDING' },
      { commandId: 'cmd-1', status: 'NACK' },
      now,
      TIMING,
    );
    expect(nack.kind).toBe('ENTER_DEGRADED');

    const offline = evaluateControllerAck(
      state,
      { commandId: 'cmd-1', targetPhase: 'NS_GREEN', status: 'PENDING' },
      { commandId: 'cmd-1', status: 'OFFLINE' },
      now,
      TIMING,
    );
    expect(offline.kind).toBe('ENTER_DEGRADED');
    if (offline.kind === 'ENTER_DEGRADED') {
      expect(offline.controllerStatus).toBe('OFFLINE');
    }

    const duplicate = evaluateControllerAck(
      state,
      { commandId: 'cmd-1', targetPhase: 'NS_GREEN', status: 'ACKED' },
      { commandId: 'cmd-1', status: 'ACK' },
      now,
      TIMING,
    );
    expect(duplicate.kind).toBe('IGNORED_DUPLICATE');

    const stale = evaluateControllerAck(
      makeState({ pendingCommandId: 'cmd-2' }),
      { commandId: 'cmd-1', targetPhase: 'NS_GREEN', status: 'PENDING' },
      { commandId: 'cmd-1', status: 'ACK' },
      now,
      TIMING,
    );
    expect(stale.kind).toBe('IGNORED_STALE');
  });
});

describe('Arbitration rules', () => {
  it('grants manual override with 5-minute expiration and rejects during emergency', () => {
    const now = new Date('2026-12-07T00:00:00.000Z');
    const autoState = makeState({ mode: 'AUTOMATIC' });
    const granted = arbitrateManualGreenRequest(autoState, 'EAST', now, TIMING);
    expect(granted.accepted).toBe(true);
    if (granted.accepted) {
      expect(granted.targetPhase).toBe('EW_GREEN');
      expect(granted.manualExpiresAt?.getTime()).toBe(now.getTime() + 300000);
    }

    const emergencyState = makeState({ mode: 'EMERGENCY', emergencyDirection: 'NORTH' });
    const blocked = arbitrateManualGreenRequest(emergencyState, 'EAST', now, TIMING);
    expect(blocked.accepted).toBe(false);
    if (!blocked.accepted) {
      expect(blocked.code).toBe('EMERGENCY_ACTIVE');
    }
  });

  it('detects manual override expiration and allows returning to automatic', () => {
    const start = new Date('2026-12-07T00:00:00.000Z');
    const manualState = makeState({
      mode: 'MANUAL',
      manualTargetPhase: 'NS_GREEN',
      manualExpiresAt: new Date(start.getTime() + 300000),
    });

    expect(hasManualOverrideExpired(manualState, new Date(start.getTime() + 299999))).toBe(false);
    expect(hasManualOverrideExpired(manualState, new Date(start.getTime() + 300000))).toBe(true);

    const returned = arbitrateReturnToAutomatic(manualState);
    expect(returned.accepted).toBe(true);
  });
});
