import crypto from 'node:crypto';
import { logger } from '../config/logger.js';
import type {
  PlcControllerAdapter,
  PlcSimulationMode,
} from '../controller/plcAdapter.js';
import {
  arbitrateManualGreenRequest,
  arbitrateReturnToAutomatic,
  hasManualOverrideExpired,
} from '../domain/arbitration.js';
import { phaseToSignals } from '../domain/safety.js';
import { selectNextPhase } from '../domain/scheduler.js';
import {
  evaluateControllerAck,
  planDeadlineAdvance,
  planTransitionToGreen,
} from '../domain/stateMachine.js';
import {
  DIRECTIONS,
  type ControllerAckStatus,
  type Direction,
  type DirectionQueueSummary,
  type JunctionState,
  type OperatorCommandType,
  type PhaseScore,
  type QueuedVehicle,
  type SignalPhase,
  type TimingConfig,
} from '../domain/types.js';
import { ConflictError, NotFoundError } from '../persistence/errors.js';
import type {
  AuditHistoryFilter,
  AuditLogRecord,
  ControllerCommandRecord,
  JunctionRepository,
  TelemetryInput,
  TelemetryOutcome,
} from '../persistence/junctionRepository.js';
import type { JunctionActorManager } from './junctionActor.js';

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

export interface InterlockServiceConfig {
  timing: TimingConfig;
  commandTimeoutMs: number;
  nowProvider?: () => Date;
}

export class InterlockService {
  private readonly now: () => Date;

  constructor(
    private readonly repo: JunctionRepository,
    private readonly actors: JunctionActorManager,
    private readonly plc: PlcControllerAdapter,
    private readonly config: InterlockServiceConfig,
  ) {
    this.now = config.nowProvider ?? (() => new Date());
    this.plc.setResponseHandler(async (payload) => {
      try {
        await this.processControllerAck({
          commandId: payload.commandId,
          status: payload.status,
          acknowledgedPhase: payload.acknowledgedPhase,
          reason: payload.reason,
        });
      } catch (error) {
        logger.error('Failed to process simulated PLC callback', {
          commandId: payload.commandId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    });
  }

  async listJunctions(): Promise<JunctionDetailView[]> {
    const junctions = await this.repo.listJunctions();
    return Promise.all(
      junctions.map((junction) => this.buildJunctionDetail(junction)),
    );
  }

  async getJunctionDetail(idOrCode: string): Promise<JunctionDetailView> {
    const junction = await this.repo.requireByIdOrCode(idOrCode);
    return this.buildJunctionDetail(junction);
  }

  async createJunction(code: string, name: string): Promise<JunctionDetailView> {
    const created = await this.repo.createJunction(code, name);
    return this.buildJunctionDetail(created);
  }

  async getAuditHistory(
    idOrCode: string,
    filter: AuditHistoryFilter,
  ): Promise<AuditLogRecord[]> {
    const junction = await this.repo.requireByIdOrCode(idOrCode);
    return this.repo.queryAuditHistory(junction.id, filter);
  }

  async setPlcSimulationMode(
    idOrCode: string,
    mode: PlcSimulationMode,
    delayMs?: number,
  ): Promise<JunctionDetailView> {
    const junction = await this.repo.requireByIdOrCode(idOrCode);
    this.plc.setJunctionMode(junction.id, mode, delayMs);
    await this.repo.appendAuditLog({
      junctionId: junction.id,
      eventType: 'PLC_SIMULATION_CONFIGURED',
      mode: junction.mode,
      result: 'ACCEPTED',
      details: { mode, delayMs: delayMs ?? null },
    });
    return this.buildJunctionDetail(junction);
  }

  async ingestTelemetry(input: TelemetryInput): Promise<{
    outcome: TelemetryOutcome;
    detail: JunctionDetailView;
  }> {
    const junction = await this.repo.requireByIdOrCode(input.junctionId);
    const resolvedInput: TelemetryInput = {
      ...input,
      junctionId: junction.id,
    };

    const outcome = await this.actors.enqueue(junction.id, async () => {
      const fresh = await this.repo.requireByIdOrCode(junction.id);
      const result = await this.repo.ingestTelemetryAtomic(fresh, resolvedInput);
      if (result.status === 'ACCEPTED') {
        await this.reconcileJunctionLocked(junction.id);
      }
      return result;
    });

    const detail = await this.getJunctionDetail(junction.id);
    return { outcome, detail };
  }

  async handleOperatorCommand(
    idOrCode: string,
    input: {
      command: OperatorCommandType;
      direction?: Direction;
      operatorId?: string;
    },
  ): Promise<JunctionDetailView> {
    const junction = await this.repo.requireByIdOrCode(idOrCode);

    await this.actors.enqueue(junction.id, async () => {
      const state = await this.repo.requireByIdOrCode(junction.id);
      const now = this.now();

      if (input.command === 'MANUAL_GREEN_REQUEST') {
        if (!input.direction) {
          throw new ConflictError(
            'DIRECTION_REQUIRED',
            'direction is required for MANUAL_GREEN_REQUEST',
          );
        }

        const decision = arbitrateManualGreenRequest(
          state,
          input.direction,
          now,
          this.config.timing,
        );

        if (!decision.accepted) {
          await this.repo.appendAuditLog({
            junctionId: state.id,
            eventType: 'MANUAL_GREEN_REQUEST',
            direction: input.direction,
            mode: state.mode,
            result: 'REJECTED',
            details: {
              code: decision.code,
              reason: decision.reason,
              operatorId: input.operatorId ?? null,
            },
          });
          throw new ConflictError(decision.code, decision.reason);
        }

        await this.repo.updateJunctionWithAudit(
          state.id,
          state.version,
          {
            mode: 'MANUAL',
            manualTargetPhase: decision.targetPhase,
            manualExpiresAt: decision.manualExpiresAt,
          },
          {
            eventType: 'MANUAL_GREEN_REQUEST',
            direction: input.direction,
            mode: 'MANUAL',
            result: 'ACCEPTED',
            details: {
              targetPhase: decision.targetPhase,
              expiresAt: decision.manualExpiresAt?.toISOString() ?? null,
              operatorId: input.operatorId ?? null,
            },
          },
        );

        await this.reconcileJunctionLocked(state.id);
        return;
      }

      const decision = arbitrateReturnToAutomatic(state);
      if (!decision.accepted) {
        await this.repo.appendAuditLog({
          junctionId: state.id,
          eventType: 'RETURN_TO_AUTOMATIC',
          mode: state.mode,
          result: 'REJECTED',
          details: {
            code: decision.code,
            reason: decision.reason,
            operatorId: input.operatorId ?? null,
          },
        });
        throw new ConflictError(decision.code, decision.reason);
      }

      await this.repo.updateJunctionWithAudit(
        state.id,
        state.version,
        {
          mode: 'AUTOMATIC',
          manualTargetPhase: null,
          manualExpiresAt: null,
        },
        {
          eventType: 'RETURN_TO_AUTOMATIC',
          mode: 'AUTOMATIC',
          result: 'ACCEPTED',
          details: {
            operatorId: input.operatorId ?? null,
          },
        },
      );

      await this.reconcileJunctionLocked(state.id);
    });

    return this.getJunctionDetail(junction.id);
  }

  async processControllerAck(input: {
    commandId: string;
    status: ControllerAckStatus;
    acknowledgedPhase?: SignalPhase;
    delayMs?: number;
    reason?: string;
  }): Promise<{
    result: 'APPLIED_ACK' | 'ENTER_DEGRADED' | 'IGNORED_DUPLICATE' | 'IGNORED_STALE' | 'SCHEDULED_DELAYED_ACK';
    reason?: string;
    detail: JunctionDetailView;
  }> {
    const cmdRecord = await this.repo.getPendingCommand(input.commandId);
    if (!cmdRecord) {
      throw new NotFoundError(
        'COMMAND_NOT_FOUND',
        `Controller command "${input.commandId}" not found`,
      );
    }

    if (input.status === 'DELAYED_ACK') {
      const effectiveDelayMs = input.delayMs ?? 1000;
      if (effectiveDelayMs > 0) {
        this.plc.scheduleDelayedResponse(
          {
            commandId: input.commandId,
            status: 'ACK',
            acknowledgedPhase: input.acknowledgedPhase ?? cmdRecord.targetPhase,
            reason: input.reason,
          },
          effectiveDelayMs,
        );
        const detail = await this.getJunctionDetail(cmdRecord.junctionId);
        return {
          result: 'SCHEDULED_DELAYED_ACK',
          reason: `Scheduled ACK after ${effectiveDelayMs}ms`,
          detail,
        };
      }
    }

    const outcome = await this.actors.enqueue(cmdRecord.junctionId, async () => {
      const state = await this.repo.requireByIdOrCode(cmdRecord.junctionId);
      const freshCmd = await this.repo.getPendingCommand(input.commandId);
      if (!freshCmd) {
        throw new NotFoundError(
          'COMMAND_NOT_FOUND',
          `Controller command "${input.commandId}" not found`,
        );
      }

      const now = this.now();
      const evaluation = evaluateControllerAck(
        state,
        {
          commandId: freshCmd.commandId,
          targetPhase: freshCmd.targetPhase,
          status: freshCmd.status,
        },
        {
          commandId: input.commandId,
          status: input.status,
          acknowledgedPhase: input.acknowledgedPhase,
          reason: input.reason,
        },
        now,
        this.config.timing,
      );

      if (
        evaluation.kind === 'IGNORED_DUPLICATE' ||
        evaluation.kind === 'IGNORED_STALE'
      ) {
        await this.repo.appendAuditLog({
          junctionId: state.id,
          eventType: 'CONTROLLER_ACK',
          mode: state.mode,
          result: evaluation.kind,
          details: {
            commandId: input.commandId,
            status: input.status,
            reason: evaluation.reason,
          },
        });
        return { result: evaluation.kind, reason: evaluation.reason };
      }

      if (evaluation.kind === 'ENTER_DEGRADED') {
        await this.repo.updateJunctionWithAudit(
          state.id,
          state.version,
          {
            mode: 'DEGRADED',
            controllerStatus: evaluation.controllerStatus,
            pendingCommandId: null,
            transitionTargetPhase: null,
            transitionDeadlineAt: null,
            degradedReason: evaluation.reason,
          },
          {
            eventType: 'CONTROLLER_FAULT',
            mode: 'DEGRADED',
            result: input.status,
            details: {
              commandId: input.commandId,
              reason: evaluation.reason,
            },
          },
          undefined,
          {
            commandId: input.commandId,
            status: 'NACKED',
            acknowledgedPhase: input.acknowledgedPhase ?? null,
            failureReason: evaluation.reason,
            ackedAt: now,
          },
        );
        return { result: 'ENTER_DEGRADED' as const, reason: evaluation.reason };
      }

      await this.repo.updateJunctionWithAudit(
        state.id,
        state.version,
        {
          actualPhase: evaluation.actualPhase,
          actualSignals: evaluation.actualSignals,
          pendingCommandId: null,
          controllerStatus: 'ONLINE',
          phaseStartedAt: now,
          ...(evaluation.clearanceDeadline
            ? {
                transitionStartedAt: now,
                transitionDeadlineAt: evaluation.clearanceDeadline,
              }
            : {}),
        },
        {
          eventType: 'CONTROLLER_ACK',
          mode: state.mode,
          result: 'ACKED',
          details: {
            commandId: input.commandId,
            actualPhase: evaluation.actualPhase,
          },
        },
        undefined,
        {
          commandId: input.commandId,
          status: 'ACKED',
          acknowledgedPhase: evaluation.actualPhase,
          ackedAt: now,
        },
      );

      await this.reconcileJunctionLocked(state.id);
      return { result: 'APPLIED_ACK' as const };
    });

    const detail = await this.getJunctionDetail(cmdRecord.junctionId);
    return {
      result: outcome.result,
      reason: outcome.reason,
      detail,
    };
  }

  async initiateSafeRecovery(
    idOrCode: string,
    reason = 'Manual or startup safe ALL_RED recovery initiated',
  ): Promise<JunctionDetailView> {
    const junction = await this.repo.requireByIdOrCode(idOrCode);

    await this.actors.enqueue(junction.id, async () => {
      const state = await this.repo.requireByIdOrCode(junction.id);
      const now = this.now();
      const commandId = `cmd_${crypto.randomUUID()}`;
      const allRedSignals = phaseToSignals('ALL_RED');

      const commandUpdate = state.pendingCommandId
        ? {
            commandId: state.pendingCommandId,
            status: 'SUPERSEDED' as const,
            failureReason: reason,
          }
        : undefined;

      await this.repo.updateJunctionWithAudit(
        state.id,
        state.version,
        {
          mode: 'DEGRADED',
          controllerStatus: 'DEGRADED',
          desiredPhase: 'ALL_RED',
          desiredSignals: allRedSignals,
          transitionStage: 'RECOVERY_ALL_RED',
          transitionTargetPhase: null,
          transitionStartedAt: now,
          transitionDeadlineAt: null,
          pendingCommandId: commandId,
          degradedReason: reason,
        },
        {
          eventType: 'SAFE_RECOVERY_INITIATED',
          mode: 'DEGRADED',
          result: 'PENDING_ALL_RED_ACK',
          details: {
            commandId,
            reason,
          },
        },
        {
          commandId,
          targetPhase: 'ALL_RED',
          desiredSignals: allRedSignals,
          sentAt: now,
          timeoutAt: new Date(now.getTime() + this.config.commandTimeoutMs),
        },
        commandUpdate,
      );

      this.plc.dispatchCommand({
        commandId,
        junctionId: state.id,
        targetPhase: 'ALL_RED',
        desiredSignals: allRedSignals,
      });
    });

    return this.getJunctionDetail(junction.id);
  }

  async tickAllJunctions(): Promise<void> {
    const junctions = await this.repo.listJunctions();
    await Promise.all(
      junctions.map((junction) => this.tickJunction(junction.id)),
    );
  }

  async tickJunction(junctionId: string): Promise<void> {
    await this.actors.enqueue(junctionId, async () => {
      let state = await this.repo.findByIdOrCode(junctionId);
      if (!state) {
        return;
      }

      const now = this.now();

      // 1. Check for pending controller command timeout.
      if (state.pendingCommandId) {
        const pendingCmd = await this.repo.getPendingCommand(
          state.pendingCommandId,
        );
        if (
          pendingCmd &&
          pendingCmd.status === 'PENDING' &&
          now.getTime() >= pendingCmd.timeoutAt.getTime()
        ) {
          state = await this.repo.updateJunctionWithAudit(
            state.id,
            state.version,
            {
              mode: 'DEGRADED',
              controllerStatus: 'DEGRADED',
              pendingCommandId: null,
              transitionTargetPhase: null,
              transitionDeadlineAt: null,
              degradedReason: `Controller command ${pendingCmd.commandId} timed out`,
            },
            {
              eventType: 'CONTROLLER_COMMAND_TIMEOUT',
              mode: 'DEGRADED',
              result: 'TIMED_OUT',
              details: {
                commandId: pendingCmd.commandId,
                targetPhase: pendingCmd.targetPhase,
              },
            },
            undefined,
            {
              commandId: pendingCmd.commandId,
              status: 'TIMED_OUT',
              failureReason: 'Controller acknowledgement timed out',
            },
          );
          return;
        }
      }

      // 2. Check for manual override expiration.
      if (hasManualOverrideExpired(state, now)) {
        state = await this.repo.updateJunctionWithAudit(
          state.id,
          state.version,
          {
            mode: 'AUTOMATIC',
            manualTargetPhase: null,
            manualExpiresAt: null,
          },
          {
            eventType: 'MANUAL_OVERRIDE_EXPIRED',
            mode: 'AUTOMATIC',
            result: 'EXPIRED',
            details: {
              expiredAt: now.toISOString(),
            },
          },
        );
      }

      // 3. Advance transition deadlines (YELLOW -> ALL_RED -> GREEN or RECOVERY_ALL_RED -> AUTOMATIC).
      const deadlinePlan = planDeadlineAdvance(state, now, this.config.timing);
      if (deadlinePlan.kind === 'COMPLETE_RECOVERY') {
        await this.repo.updateJunctionWithAudit(
          state.id,
          state.version,
          {
            mode: 'AUTOMATIC',
            controllerStatus: 'ONLINE',
            transitionStage: 'IDLE',
            transitionStartedAt: null,
            transitionDeadlineAt: null,
            degradedReason: null,
          },
          {
            eventType: 'RECOVERY_COMPLETED',
            mode: 'AUTOMATIC',
            result: 'ONLINE',
            details: {
              clearedAt: now.toISOString(),
            },
          },
        );
        await this.reconcileJunctionLocked(state.id);
        return;
      }

      if (deadlinePlan.kind === 'ISSUE_COMMAND') {
        await this.issueControllerCommandLocked(state, deadlinePlan, now);
        return;
      }

      // 4. Reconcile normal scheduling if idle and healthy.
      if (
        state.mode !== 'DEGRADED' &&
        state.transitionStage === 'IDLE' &&
        state.pendingCommandId === null
      ) {
        await this.reconcileJunctionLocked(state.id);
      }
    });
  }

  private async reconcileJunctionLocked(junctionId: string): Promise<void> {
    let state = await this.repo.requireByIdOrCode(junctionId);
    if (
      state.mode === 'DEGRADED' ||
      state.controllerStatus !== 'ONLINE' ||
      state.pendingCommandId !== null
    ) {
      return;
    }

    const now = this.now();
    const vehicles = await this.repo.getQueuedVehicles(junctionId);
    const decision = selectNextPhase(vehicles, now);

    // Emergency preemption supersedes both AUTOMATIC and MANUAL modes.
    if (decision.isEmergencyPreemption && decision.targetPhase) {
      if (
        state.mode !== 'EMERGENCY' ||
        state.emergencyDirection !== decision.emergencyDirection
      ) {
        state = await this.repo.updateJunctionWithAudit(
          state.id,
          state.version,
          {
            mode: 'EMERGENCY',
            emergencyDirection: decision.emergencyDirection,
            manualTargetPhase: null,
            manualExpiresAt: null,
          },
          {
            eventType: 'EMERGENCY_PREEMPTION',
            direction: decision.emergencyDirection,
            mode: 'EMERGENCY',
            result: 'PREEMPTED',
            details: {
              previousMode: state.mode,
              targetPhase: decision.targetPhase,
            },
          },
        );
      }

      const plan = planTransitionToGreen(
        state,
        decision.targetPhase,
        now,
        this.config.timing,
      );
      await this.applyTransitionPlanLocked(state, plan, now);
      return;
    }

    if (state.mode === 'EMERGENCY') {
      state = await this.repo.updateJunctionWithAudit(
        state.id,
        state.version,
        {
          mode: 'AUTOMATIC',
          emergencyDirection: null,
        },
        {
          eventType: 'EMERGENCY_CLEARED',
          mode: 'AUTOMATIC',
          result: 'RESUMED_AUTOMATIC',
          details: {},
        },
      );
    }

    if (state.mode === 'MANUAL') {
      if (!state.manualTargetPhase) {
        return;
      }
      const plan = planTransitionToGreen(
        state,
        state.manualTargetPhase,
        now,
        this.config.timing,
      );
      await this.applyTransitionPlanLocked(state, plan, now);
      return;
    }

    if (!decision.targetPhase) {
      return;
    }

    const plan = planTransitionToGreen(
      state,
      decision.targetPhase,
      now,
      this.config.timing,
    );
    await this.applyTransitionPlanLocked(state, plan, now);
  }

  private async applyTransitionPlanLocked(
    state: JunctionState,
    plan: ReturnType<typeof planTransitionToGreen>,
    now: Date,
  ): Promise<void> {
    if (plan.kind === 'NOOP' || plan.kind === 'BLOCKED') {
      return;
    }

    if (plan.kind === 'UPDATE_TARGET') {
      await this.repo.updateJunctionWithAudit(
        state.id,
        state.version,
        {
          transitionTargetPhase: plan.nextTransitionTargetPhase,
        },
        {
          eventType: 'TRANSITION_TARGET_UPDATED',
          mode: state.mode,
          result: 'UPDATED',
          details: {
            nextTransitionTargetPhase: plan.nextTransitionTargetPhase,
          },
        },
      );
      return;
    }

    if (plan.kind === 'ISSUE_COMMAND') {
      await this.issueControllerCommandLocked(state, plan, now);
    }
  }

  private async issueControllerCommandLocked(
    state: JunctionState,
    plan: Extract<ReturnType<typeof planTransitionToGreen>, { kind: 'ISSUE_COMMAND' }>,
    now: Date,
  ): Promise<void> {
    const commandId = `cmd_${crypto.randomUUID()}`;

    await this.repo.updateJunctionWithAudit(
      state.id,
      state.version,
      {
        desiredPhase: plan.nextDesiredPhase,
        desiredSignals: plan.nextDesiredSignals,
        transitionStage: plan.nextTransitionStage,
        transitionTargetPhase: plan.nextTransitionTargetPhase,
        transitionStartedAt: plan.transitionStartedAt,
        transitionDeadlineAt: plan.transitionDeadlineAt,
        pendingCommandId: commandId,
      },
      {
        eventType: 'CONTROLLER_COMMAND_ISSUED',
        mode: state.mode,
        result: 'PENDING_ACK',
        details: {
          commandId,
          targetPhase: plan.nextDesiredPhase,
          transitionStage: plan.nextTransitionStage,
          transitionTargetPhase: plan.nextTransitionTargetPhase,
        },
      },
      {
        commandId,
        targetPhase: plan.nextDesiredPhase,
        desiredSignals: plan.nextDesiredSignals,
        sentAt: now,
        timeoutAt: new Date(now.getTime() + this.config.commandTimeoutMs),
      },
    );

    this.plc.dispatchCommand({
      commandId,
      junctionId: state.id,
      targetPhase: plan.nextDesiredPhase,
      desiredSignals: plan.nextDesiredSignals,
    });
  }

  private async buildJunctionDetail(
    junction: JunctionState,
  ): Promise<JunctionDetailView> {
    const [vehicles, recentCommands] = await Promise.all([
      this.repo.getQueuedVehicles(junction.id),
      this.repo.getLatestCommands(junction.id, 10),
    ]);

    const now = this.now();
    const decision = selectNextPhase(vehicles, now);
    const queues: DirectionQueueSummary[] = DIRECTIONS.map((direction) => {
      const dirVehicles: QueuedVehicle[] = vehicles.filter(
        (vehicle) => vehicle.direction === direction,
      );
      return {
        direction,
        count: dirVehicles.length,
        hasEmergency: dirVehicles.some(
          (vehicle) => vehicle.vehicleType === 'EMERGENCY',
        ),
        oldestArrivedAt: dirVehicles[0]?.arrivedAt ?? null,
        vehicles: dirVehicles,
      };
    });

    const pendingCommand = junction.pendingCommandId
      ? (recentCommands.find(
          (command) => command.commandId === junction.pendingCommandId,
        ) ?? (await this.repo.getPendingCommand(junction.pendingCommandId)))
      : null;

    const transitionRemainingMs = junction.transitionDeadlineAt
      ? Math.max(0, junction.transitionDeadlineAt.getTime() - now.getTime())
      : null;

    return {
      junction,
      queues,
      totalQueued: vehicles.length,
      scores: decision.scores,
      pendingCommand,
      recentCommands,
      plcSimulation: this.plc.getJunctionMode(junction.id),
      transitionRemainingMs,
    };
  }
}
