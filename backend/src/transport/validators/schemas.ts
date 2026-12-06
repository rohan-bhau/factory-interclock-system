import { z } from 'zod';
import {
  CONTROLLER_ACK_STATUSES,
  DIRECTIONS,
  JUNCTION_MODES,
  OPERATOR_COMMANDS,
  SIGNAL_PHASES,
  TELEMETRY_EVENT_TYPES,
  VEHICLE_TYPES,
} from '../../domain/types.js';

export const telemetryEventSchema = z
  .object({
    event_id: z.string().trim().min(1).max(128),
    junction_id: z.string().trim().min(1).max(128),
    vehicle_id: z.string().trim().min(1).max(128),
    vehicle_type: z.enum(VEHICLE_TYPES),
    event_type: z.enum(TELEMETRY_EVENT_TYPES),
    direction: z.enum(DIRECTIONS),
    sequence_no: z.number().int().min(1),
    timestamp: z.string().datetime({ offset: true }).transform((value) => new Date(value)),
  })
  .strict();

export const createJunctionSchema = z
  .object({
    code: z
      .string()
      .trim()
      .min(2)
      .max(32)
      .regex(/^[A-Za-z0-9_-]+$/, 'code may only contain letters, numbers, underscores, and hyphens'),
    name: z.string().trim().min(2).max(100),
  })
  .strict();

export const operatorCommandSchema = z
  .object({
    command: z.enum(OPERATOR_COMMANDS),
    direction: z.enum(DIRECTIONS).optional(),
    operator_id: z.string().trim().min(1).max(64).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.command === 'MANUAL_GREEN_REQUEST' && !value.direction) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['direction'],
        message: 'direction is required when command is MANUAL_GREEN_REQUEST',
      });
    }
  });

export const controllerAckSchema = z
  .object({
    command_id: z.string().trim().min(1).max(128),
    status: z.enum(CONTROLLER_ACK_STATUSES),
    acknowledged_phase: z.enum(SIGNAL_PHASES).optional(),
    delay_ms: z.number().int().min(0).max(30000).optional(),
    reason: z.string().trim().max(256).optional(),
  })
  .strict();

export const plcSimulationModeSchema = z
  .object({
    mode: z.enum([
      'AUTO_ACK',
      'MANUAL',
      'FORCE_NACK',
      'FORCE_OFFLINE',
      'DELAYED_ACK',
    ]),
    delay_ms: z.number().int().min(0).max(30000).optional(),
  })
  .strict();

export const historyQuerySchema = z
  .object({
    event_type: z.string().trim().min(1).max(64).optional(),
    direction: z.enum(DIRECTIONS).optional(),
    mode: z.enum(JUNCTION_MODES).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
  })
  .strict();
