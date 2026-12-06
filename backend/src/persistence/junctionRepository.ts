import type {
  ActiveVehicle as PrismaActiveVehicle,
  AuditLog as PrismaAuditLog,
  ControllerCommand as PrismaControllerCommand,
  Junction as PrismaJunction,
  PrismaClient,
} from '@prisma/client';
import { phaseToSignals } from '../domain/safety.js';
import type {
  ControllerStatus,
  Direction,
  GreenPhase,
  JunctionMode,
  JunctionState,
  QueuedVehicle,
  SignalMap,
  SignalPhase,
  TelemetryEventType,
  TransitionStage,
  VehicleType,
} from '../domain/types.js';
import { ConflictError, NotFoundError } from './errors.js';

export interface TelemetryInput {
  eventId: string;
  junctionId: string;
  vehicleId: string;
  vehicleType: VehicleType;
  eventType: TelemetryEventType;
  direction: Direction;
  sequenceNo: number;
  timestamp: Date;
}

export interface TelemetryOutcome {
  status: 'ACCEPTED' | 'DUPLICATE' | 'OUT_OF_ORDER' | 'REJECTED';
  reason?: string;
  junctionId: string;
}

export interface AuditHistoryFilter {
  eventType?: string;
  direction?: Direction;
  mode?: JunctionMode;
  limit: number;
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
  createdAt: Date;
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
  sentAt: Date;
  timeoutAt: Date;
  ackedAt: Date | null;
}

function parseJsonObject<T>(raw: string): T {
  return JSON.parse(raw) as T;
}

export function mapJunctionRow(row: PrismaJunction): JunctionState {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    mode: row.mode as JunctionMode,
    desiredPhase: row.desiredPhase as SignalPhase,
    actualPhase: row.actualPhase as SignalPhase,
    desiredSignals: parseJsonObject<SignalMap>(row.desiredSignals),
    actualSignals: parseJsonObject<SignalMap>(row.actualSignals),
    controllerStatus: row.controllerStatus as ControllerStatus,
    transitionStage: row.transitionStage as TransitionStage,
    transitionTargetPhase: (row.transitionTargetPhase as GreenPhase | null) ?? null,
    transitionStartedAt: row.transitionStartedAt,
    transitionDeadlineAt: row.transitionDeadlineAt,
    phaseStartedAt: row.phaseStartedAt,
    manualTargetPhase: (row.manualTargetPhase as GreenPhase | null) ?? null,
    manualExpiresAt: row.manualExpiresAt,
    emergencyDirection: (row.emergencyDirection as Direction | null) ?? null,
    pendingCommandId: row.pendingCommandId,
    degradedReason: row.degradedReason,
    version: row.version,
  };
}

export function mapVehicleRow(row: PrismaActiveVehicle): QueuedVehicle {
  return {
    vehicleId: row.vehicleId,
    vehicleType: row.vehicleType as VehicleType,
    direction: row.direction as Direction,
    arrivedAt: row.arrivedAt,
  };
}

export function mapAuditRow(row: PrismaAuditLog): AuditLogRecord {
  return {
    id: row.id,
    junctionId: row.junctionId,
    eventType: row.eventType,
    direction: (row.direction as Direction | null) ?? null,
    vehicleId: row.vehicleId,
    mode: row.mode as JunctionMode,
    result: row.result,
    details: parseJsonObject<Record<string, unknown>>(row.details),
    createdAt: row.createdAt,
  };
}

export function mapCommandRow(row: PrismaControllerCommand): ControllerCommandRecord {
  return {
    id: row.id,
    commandId: row.commandId,
    junctionId: row.junctionId,
    targetPhase: row.targetPhase as SignalPhase,
    desiredSignals: parseJsonObject<SignalMap>(row.desiredSignals),
    status: row.status as ControllerCommandRecord['status'],
    acknowledgedPhase: (row.acknowledgedPhase as SignalPhase | null) ?? null,
    failureReason: row.failureReason,
    sentAt: row.sentAt,
    timeoutAt: row.timeoutAt,
    ackedAt: row.ackedAt,
  };
}

export class JunctionRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async listJunctions(): Promise<JunctionState[]> {
    const rows = await this.prisma.junction.findMany({
      orderBy: { createdAt: 'asc' },
    });
    return rows.map(mapJunctionRow);
  }

  async findByIdOrCode(idOrCode: string): Promise<JunctionState | null> {
    const row = await this.prisma.junction.findFirst({
      where: {
        OR: [{ id: idOrCode }, { code: idOrCode }],
      },
    });
    return row ? mapJunctionRow(row) : null;
  }

  async requireByIdOrCode(idOrCode: string): Promise<JunctionState> {
    const junction = await this.findByIdOrCode(idOrCode);
    if (!junction) {
      throw new NotFoundError('JUNCTION_NOT_FOUND', `Junction "${idOrCode}" not found`);
    }
    return junction;
  }

  async createJunction(code: string, name: string): Promise<JunctionState> {
    const normalizedCode = code.trim().toUpperCase();
    const existing = await this.prisma.junction.findUnique({
      where: { code: normalizedCode },
    });
    if (existing) {
      throw new ConflictError(
        'JUNCTION_CODE_EXISTS',
        `Junction with code "${normalizedCode}" already exists`,
      );
    }

    const allRed = JSON.stringify(phaseToSignals('ALL_RED'));
    const created = await this.prisma.$transaction(async (tx) => {
      const row = await tx.junction.create({
        data: {
          code: normalizedCode,
          name: name.trim(),
          mode: 'AUTOMATIC',
          desiredPhase: 'ALL_RED',
          actualPhase: 'ALL_RED',
          desiredSignals: allRed,
          actualSignals: allRed,
          controllerStatus: 'ONLINE',
          transitionStage: 'IDLE',
          version: 1,
        },
      });

      await tx.auditLog.create({
        data: {
          junctionId: row.id,
          eventType: 'JUNCTION_CREATED',
          mode: 'AUTOMATIC',
          result: 'ACCEPTED',
          details: JSON.stringify({ code: row.code, name: row.name }),
        },
      });

      return row;
    });

    return mapJunctionRow(created);
  }

  async getQueuedVehicles(junctionId: string): Promise<QueuedVehicle[]> {
    const rows = await this.prisma.activeVehicle.findMany({
      where: { junctionId },
      orderBy: { arrivedAt: 'asc' },
    });
    return rows.map(mapVehicleRow);
  }

  async getPendingCommand(commandId: string): Promise<ControllerCommandRecord | null> {
    const row = await this.prisma.controllerCommand.findUnique({
      where: { commandId },
    });
    return row ? mapCommandRow(row) : null;
  }

  async getLatestCommands(
    junctionId: string,
    limit = 10,
  ): Promise<ControllerCommandRecord[]> {
    const rows = await this.prisma.controllerCommand.findMany({
      where: { junctionId },
      orderBy: { sentAt: 'desc' },
      take: limit,
    });
    return rows.map(mapCommandRow);
  }

  async findTimedOutPendingCommands(now: Date): Promise<ControllerCommandRecord[]> {
    const rows = await this.prisma.controllerCommand.findMany({
      where: {
        status: 'PENDING',
        timeoutAt: { lte: now },
      },
      orderBy: { timeoutAt: 'asc' },
    });
    return rows.map(mapCommandRow);
  }

  async ingestTelemetryAtomic(
    junction: JunctionState,
    input: TelemetryInput,
  ): Promise<TelemetryOutcome> {
    return this.prisma.$transaction(async (tx) => {
      const existingEvent = await tx.telemetryEvent.findUnique({
        where: { eventId: input.eventId },
      });

      if (existingEvent) {
        await tx.auditLog.create({
          data: {
            junctionId: junction.id,
            eventType: input.eventType,
            direction: input.direction,
            vehicleId: input.vehicleId,
            mode: junction.mode,
            result: 'DUPLICATE',
            details: JSON.stringify({
              eventId: input.eventId,
              sequenceNo: input.sequenceNo,
              reason: 'Duplicate event_id ignored',
            }),
          },
        });
        return {
          status: 'DUPLICATE',
          reason: 'Duplicate event_id ignored',
          junctionId: junction.id,
        };
      }

      const seqRow = await tx.vehicleSequence.findUnique({
        where: {
          junctionId_vehicleId: {
            junctionId: junction.id,
            vehicleId: input.vehicleId,
          },
        },
      });

      if (seqRow && input.sequenceNo <= seqRow.lastSequenceNo) {
        const reason = `Out-of-order sequence_no ${input.sequenceNo} (last accepted: ${seqRow.lastSequenceNo})`;
        await tx.telemetryEvent.create({
          data: {
            eventId: input.eventId,
            junctionId: junction.id,
            vehicleId: input.vehicleId,
            vehicleType: input.vehicleType,
            eventType: input.eventType,
            direction: input.direction,
            sequenceNo: input.sequenceNo,
            eventTimestamp: input.timestamp,
            processingStatus: 'OUT_OF_ORDER',
            rejectionReason: reason,
          },
        });

        await tx.auditLog.create({
          data: {
            junctionId: junction.id,
            eventType: input.eventType,
            direction: input.direction,
            vehicleId: input.vehicleId,
            mode: junction.mode,
            result: 'OUT_OF_ORDER',
            details: JSON.stringify({
              eventId: input.eventId,
              sequenceNo: input.sequenceNo,
              lastSequenceNo: seqRow.lastSequenceNo,
              reason,
            }),
          },
        });

        return {
          status: 'OUT_OF_ORDER',
          reason,
          junctionId: junction.id,
        };
      }

      if (input.eventType === 'VEHICLE_CLEARED') {
        const existingVehicle = await tx.activeVehicle.findUnique({
          where: {
            junctionId_vehicleId: {
              junctionId: junction.id,
              vehicleId: input.vehicleId,
            },
          },
        });

        if (!existingVehicle) {
          const reason = `Vehicle ${input.vehicleId} is not currently queued at this junction`;
          await tx.telemetryEvent.create({
            data: {
              eventId: input.eventId,
              junctionId: junction.id,
              vehicleId: input.vehicleId,
              vehicleType: input.vehicleType,
              eventType: input.eventType,
              direction: input.direction,
              sequenceNo: input.sequenceNo,
              eventTimestamp: input.timestamp,
              processingStatus: 'REJECTED',
              rejectionReason: reason,
            },
          });

          await tx.auditLog.create({
            data: {
              junctionId: junction.id,
              eventType: input.eventType,
              direction: input.direction,
              vehicleId: input.vehicleId,
              mode: junction.mode,
              result: 'REJECTED',
              details: JSON.stringify({
                eventId: input.eventId,
                sequenceNo: input.sequenceNo,
                reason,
              }),
            },
          });

          return {
            status: 'REJECTED',
            reason,
            junctionId: junction.id,
          };
        }

        await tx.activeVehicle.delete({
          where: { id: existingVehicle.id },
        });
      } else {
        await tx.activeVehicle.upsert({
          where: {
            junctionId_vehicleId: {
              junctionId: junction.id,
              vehicleId: input.vehicleId,
            },
          },
          create: {
            junctionId: junction.id,
            vehicleId: input.vehicleId,
            vehicleType: input.vehicleType,
            direction: input.direction,
            arrivedAt: input.timestamp,
          },
          update: {
            vehicleType: input.vehicleType,
            direction: input.direction,
          },
        });
      }

      await tx.vehicleSequence.upsert({
        where: {
          junctionId_vehicleId: {
            junctionId: junction.id,
            vehicleId: input.vehicleId,
          },
        },
        create: {
          junctionId: junction.id,
          vehicleId: input.vehicleId,
          lastSequenceNo: input.sequenceNo,
        },
        update: {
          lastSequenceNo: input.sequenceNo,
        },
      });

      await tx.telemetryEvent.create({
        data: {
          eventId: input.eventId,
          junctionId: junction.id,
          vehicleId: input.vehicleId,
          vehicleType: input.vehicleType,
          eventType: input.eventType,
          direction: input.direction,
          sequenceNo: input.sequenceNo,
          eventTimestamp: input.timestamp,
          processingStatus: 'ACCEPTED',
        },
      });

      await tx.auditLog.create({
        data: {
          junctionId: junction.id,
          eventType: input.eventType,
          direction: input.direction,
          vehicleId: input.vehicleId,
          mode: junction.mode,
          result: 'ACCEPTED',
          details: JSON.stringify({
            eventId: input.eventId,
            vehicleType: input.vehicleType,
            sequenceNo: input.sequenceNo,
          }),
        },
      });

      return {
        status: 'ACCEPTED',
        junctionId: junction.id,
      };
    });
  }

  async updateJunctionWithAudit(
    junctionId: string,
    expectedVersion: number,
    data: Partial<{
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
    }>,
    audit?: {
      eventType: string;
      direction?: Direction | null;
      vehicleId?: string | null;
      mode: JunctionMode;
      result: string;
      details: Record<string, unknown>;
    },
    commandCreate?: {
      commandId: string;
      targetPhase: SignalPhase;
      desiredSignals: SignalMap;
      sentAt: Date;
      timeoutAt: Date;
    },
    commandUpdate?: {
      commandId: string;
      status: 'ACKED' | 'NACKED' | 'TIMED_OUT' | 'SUPERSEDED';
      acknowledgedPhase?: SignalPhase | null;
      failureReason?: string | null;
      ackedAt?: Date | null;
    },
  ): Promise<JunctionState> {
    return this.prisma.$transaction(async (tx) => {
      if (commandCreate) {
        await tx.controllerCommand.create({
          data: {
            commandId: commandCreate.commandId,
            junctionId,
            targetPhase: commandCreate.targetPhase,
            desiredSignals: JSON.stringify(commandCreate.desiredSignals),
            status: 'PENDING',
            sentAt: commandCreate.sentAt,
            timeoutAt: commandCreate.timeoutAt,
          },
        });
      }

      if (commandUpdate) {
        await tx.controllerCommand.update({
          where: { commandId: commandUpdate.commandId },
          data: {
            status: commandUpdate.status,
            acknowledgedPhase: commandUpdate.acknowledgedPhase ?? undefined,
            failureReason: commandUpdate.failureReason ?? undefined,
            ackedAt: commandUpdate.ackedAt ?? undefined,
          },
        });
      }

      const updateResult = await tx.junction.updateMany({
        where: { id: junctionId, version: expectedVersion },
        data: {
          ...(data.mode !== undefined ? { mode: data.mode } : {}),
          ...(data.desiredPhase !== undefined ? { desiredPhase: data.desiredPhase } : {}),
          ...(data.actualPhase !== undefined ? { actualPhase: data.actualPhase } : {}),
          ...(data.desiredSignals !== undefined
            ? { desiredSignals: JSON.stringify(data.desiredSignals) }
            : {}),
          ...(data.actualSignals !== undefined
            ? { actualSignals: JSON.stringify(data.actualSignals) }
            : {}),
          ...(data.controllerStatus !== undefined
            ? { controllerStatus: data.controllerStatus }
            : {}),
          ...(data.transitionStage !== undefined
            ? { transitionStage: data.transitionStage }
            : {}),
          ...(data.transitionTargetPhase !== undefined
            ? { transitionTargetPhase: data.transitionTargetPhase }
            : {}),
          ...(data.transitionStartedAt !== undefined
            ? { transitionStartedAt: data.transitionStartedAt }
            : {}),
          ...(data.transitionDeadlineAt !== undefined
            ? { transitionDeadlineAt: data.transitionDeadlineAt }
            : {}),
          ...(data.phaseStartedAt !== undefined
            ? { phaseStartedAt: data.phaseStartedAt }
            : {}),
          ...(data.manualTargetPhase !== undefined
            ? { manualTargetPhase: data.manualTargetPhase }
            : {}),
          ...(data.manualExpiresAt !== undefined
            ? { manualExpiresAt: data.manualExpiresAt }
            : {}),
          ...(data.emergencyDirection !== undefined
            ? { emergencyDirection: data.emergencyDirection }
            : {}),
          ...(data.pendingCommandId !== undefined
            ? { pendingCommandId: data.pendingCommandId }
            : {}),
          ...(data.degradedReason !== undefined
            ? { degradedReason: data.degradedReason }
            : {}),
          version: expectedVersion + 1,
        },
      });

      if (updateResult.count === 0) {
        throw new ConflictError(
          'VERSION_CONFLICT',
          'Junction state was modified concurrently; retry operation',
        );
      }

      if (audit) {
        await tx.auditLog.create({
          data: {
            junctionId,
            eventType: audit.eventType,
            direction: audit.direction ?? null,
            vehicleId: audit.vehicleId ?? null,
            mode: audit.mode,
            result: audit.result,
            details: JSON.stringify(audit.details),
          },
        });
      }

      const fresh = await tx.junction.findUniqueOrThrow({
        where: { id: junctionId },
      });
      return mapJunctionRow(fresh);
    });
  }

  async appendAuditLog(entry: {
    junctionId: string;
    eventType: string;
    direction?: Direction | null;
    vehicleId?: string | null;
    mode: JunctionMode;
    result: string;
    details: Record<string, unknown>;
  }): Promise<void> {
    await this.prisma.auditLog.create({
      data: {
        junctionId: entry.junctionId,
        eventType: entry.eventType,
        direction: entry.direction ?? null,
        vehicleId: entry.vehicleId ?? null,
        mode: entry.mode,
        result: entry.result,
        details: JSON.stringify(entry.details),
      },
    });
  }

  async queryAuditHistory(
    junctionId: string,
    filter: AuditHistoryFilter,
  ): Promise<AuditLogRecord[]> {
    const cappedLimit = Math.min(Math.max(filter.limit, 1), 200);
    const rows = await this.prisma.auditLog.findMany({
      where: {
        junctionId,
        ...(filter.eventType ? { eventType: filter.eventType } : {}),
        ...(filter.direction ? { direction: filter.direction } : {}),
        ...(filter.mode ? { mode: filter.mode } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: cappedLimit,
    });
    return rows.map(mapAuditRow);
  }
}
